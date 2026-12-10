/**
 * ============================================================================
 * tracker-qa.js — overlays de QA manual y seleccion visual asistida
 * ============================================================================
 *
 * Segundo asset del SDK. NO se carga solo: `tracking-sdk.js` inyecta este
 * archivo unicamente cuando la URL trae `?tracker_qa=` o `?tracker_pick=`
 * (herramienta interna nuestra: no tiene nada que hacer en el camino de un
 * visitante normal, y son ~43 KB — 31% del SDK — que el navegador no descarga
 * ni parsea en el caso comun).
 *
 * Contrato con el core: solo usa la superficie publica (`window.tracker.*`) y
 * el DOM. No comparte estado interno. Se ejecuta despues de que el core lo
 * inyecta, o sea con `document.body` ya existente.
 * ============================================================================
 */

;(function (global) {
  'use strict';

  // Version de ESTE modulo. El core y este archivo se publican siempre juntos
  // (mismo `deploy`), pero un deploy a medias o el cache del navegador pueden
  // dejar uno viejo y el otro nuevo: en ese caso se avisa por consola en vez
  // de dejar un desalineado invisible. Debe coincidir con `Versión:` del core.
  var QA_VERSION = '1.3.0';

  // ═══════════════════════════════════════════════════════════════════════
  // OVERLAY DE QA MANUAL — se activa SOLO si la URL trae `?tracker_qa=`
  // (nadie arma ese parámetro por accidente en una visita real). Pensado
  // para el botón "Abrir QA manual" del Panel de Pendientes cuando un item
  // quedó en manual_required: un humano abre el sitio real con este link y
  // ve, en la propia página, si el evento bajo revisión llega al dataLayer
  // — sin depender de que la automatización de Playwright pueda entrar al
  // sitio (un bloqueo externo que frenó esa corrida frena igual a una
  // segunda corrida automatizada idéntica; un navegador real de una persona
  // es la única verificación que de verdad prueba algo distinto).
  // ═══════════════════════════════════════════════════════════════════════

  function base64UrlDecode(str) {
    var base64 = str.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  /**
   * Origen del backend web (la ruta publica del frontend, que reenvia sin
   * cookie). Lo inyecta `sdk/build.cjs` con `GTM_AGENT_SDK_API_ORIGIN`; el
   * literal sin reemplazar se trata como "no configurado" (nunca como un
   * origen valido).
   */
  var API_ORIGIN = '__TRACKER_API_ORIGIN__';
  var hasApiOrigin = API_ORIGIN.indexOf('__TRACKER_') !== 0 && API_ORIGIN.length > 0;

  /**
   * Sin origen inyectado (escritorio): el verificador y el buzon de la
   * seleccion son el Worker del espacio, el mismo que sirve este archivo
   * (`<origen>/qa/verify` y `<origen>/qa/picks/<id>`). El origen sale de la URL
   * de este script, nunca del link: asi un link armado por un tercero no puede
   * elegir a quien se mandan los datos.
   */
  var SPACE_ORIGIN = (function () {
    if (hasApiOrigin) return '';
    try {
      var src = (document.currentScript && document.currentScript.src) || global.__trackingSdkQaModuleUrl || '';
      if (!src) return '';
      var url = new URL(src, global.location.href);
      var local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return url.origin;
    } catch (e) {}
    return '';
  })();

  /** Datos firmados que acompanan el envio de la seleccion al Worker del espacio (`null` en la web). */
  var activePickProof = null;

  function warn(message) {
    try {
      console.warn('[tracking-qa] ' + message);
    } catch (e) {}
  }

  /**
   * Escapa texto que vino de la PAGINA antes de interpolarlo en el HTML del
   * panel. El panel es nuestra UI de confirmacion corriendo en un sitio ajeno:
   * si el texto de un elemento, el nombre de un campo de formulario, una clave
   * de storage o una URL se insertaran crudos, el contenido del propio sitio
   * podria reescribir lo que el humano esta confirmando (cambiar el boton, el
   * resumen, inyectar markup). Se arma con `textContent`-equivalente siempre
   * que haya contenido capturado.
   */
  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Verifica la firma de un envelope `{p, s}` contra el backend. Devuelve el
   * payload solo si el backend confirma que el HMAC es valido (y no vencio);
   * `null` en cualquier otro caso (firma inventada, payload manipulado, link
   * vencido, red caida). Un solo endpoint sirve a los dos parametros
   * (`tracker_qa` y `tracker_pick`): la firma en si no depende de cual de los
   * dos la genero, solo de que el payload no fue tocado.
   *
   * La verificacion NO puede hacerse aca: este archivo es publico, cualquier
   * clave embebida seria legible y la firma se forjaria igual. En la web el
   * secreto vive solo en el backend (`QA_LINK_SECRET`); en escritorio verifica
   * el Worker del espacio con la clave publica Ed25519 registrada (`k`).
   */
  function verifyLinkSignature(envelope, context) {
    var url;
    var body;
    if (hasApiOrigin) {
      url = API_ORIGIN + '/api/qa-links/verify';
      body = { payload: envelope.p, signature: envelope.s };
    } else if (SPACE_ORIGIN && typeof envelope.k === 'string') {
      url = SPACE_ORIGIN + '/qa/verify';
      body = { payload: envelope.p, signature: envelope.s, keyId: envelope.k };
    } else {
      warn('falta el origen del verificador en el SDK: link de ' + context + ' ignorado');
      return Promise.resolve(null);
    }
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (body) {
        if (body && body.valid === true) return envelope.p;
        warn('link de ' + context + ' rechazado (firma invalida o vencida)');
        return null;
      })
      .catch(function () {
        warn('no se pudo verificar el link de ' + context + ' contra el backend');
        return null;
      });
  }

  function initManualQaOverlay() {
    try {
      var params = new URLSearchParams(global.location.search);
      var encoded = params.get('tracker_qa');
      if (!encoded) return;

      var envelope = JSON.parse(base64UrlDecode(encoded));
      // Formato esperado: `{ p: payload, s: firma }` del backend. Un payload
      // suelto (el formato viejo, sin firma) se rechaza: es exactamente el
      // vector que esto cierra — sin firma, cualquiera puede armar el link.
      if (!envelope || !envelope.p || typeof envelope.s !== 'string') {
        warn('link de QA sin firma: ignorado');
        return;
      }

      verifyLinkSignature(envelope, 'QA').then(function (payload) {
        if (!payload || !payload.expectedEvent) return;
        if (payload.eventConfig && global.tracker && typeof global.tracker.registerEvent === 'function') {
          global.tracker.registerEvent(payload.eventConfig);
        }
        renderQaPanel(payload.expectedEvent);
      });
    } catch (e) {
      // Un parámetro de QA mal armado nunca debe interferir con el tracking real de la página.
    }
  }

  /**
   * Lenguaje visual compartido por TODOS los paneles que este SDK inyecta
   * (QA manual y los 3 de selección visual asistida) — un solo lugar para
   * colores/tipografía/estructura base, para que un ajuste de paleta no
   * obligue a tocar cada panel por separado. Colores convertidos 1:1 de los
   * tokens oklch reales de `globals.css` (--primary, --muted, --border,
   * --success, etc.) — nunca un color inventado, ni siquiera acá, que se
   * inyecta en un sitio de un cliente sin acceso a las variables de tema de
   * la app real. Cada panel suma sus propias clases específicas encima de
   * esta base (nunca redefine las de acá).
   */
  var PANEL_BASE_CSS =
    '*{box-sizing:border-box}' +
    '.panel{position:relative;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;' +
    'background:#fdf8f1;color:#2b2521;border:1px solid #e4ddd6;border-radius:20px;' +
    'box-shadow:0 2px 8px -2px rgba(43,37,33,.1),0 8px 24px -4px rgba(43,37,33,.08);width:296px;max-height:min(75vh,460px);' +
    'display:flex;flex-direction:column;overflow:hidden}' +
    '.close{position:absolute;top:10px;right:10px;background:none;border:0;color:#6f6762;font-size:17px;' +
    'cursor:pointer;line-height:1;padding:4px;border-radius:8px;z-index:2}' +
    '.close:hover{color:#2b2521;background:#f0eae4}' +
    '.summary{padding:20px 20px 14px;text-align:center}' +
    '.badge{width:44px;height:44px;border-radius:999px;margin:0 auto 12px;display:flex;align-items:center;justify-content:center;background:rgba(86,94,105,.14)}' +
    '.badge.matched{background:#baf6c5}' +
    '.pulse{width:11px;height:11px;border-radius:999px;background:#565e69;animation:pulse 1.6s ease-out infinite}' +
    '@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(86,94,105,.4)}70%{box-shadow:0 0 0 9px rgba(86,94,105,0)}100%{box-shadow:0 0 0 0 rgba(86,94,105,0)}}' +
    '.headline{font-weight:700;font-size:15px;margin-bottom:3px}' +
    '.subtext{color:#6f6762;font-size:12.5px}' +
    '.subtext:empty{display:none}' +
    '.hint{font-size:11.5px;color:#6f6762;text-align:center;margin:2px 0}';

  /**
   * Ni consola técnica (nada de dataLayer/claves internas crudas en
   * pantalla) ni una tarjeta vacía sin ningún detalle — punto medio, ver
   * feedback tras las primeras dos versiones: arriba un resumen grande y
   * legible (ícono + título + ayuda corta), abajo un detalle real pero
   * traducido a algo legible (una lista prolija de lo que se fue
   * detectando, con la actividad esperada resaltada en verde). Paleta
   * cálida clara, mismo espíritu que el resto del producto (tarjeta
   * redondeada, sombra suave, gris/verde para pendiente/aprobado),
   * construida sobre `PANEL_BASE_CSS` — este panel se inyecta en un sitio
   * de un cliente, sin acceso a las variables de tema de la app. Shadow
   * DOM: nunca hereda ni filtra estilos del sitio anfitrión.
   */
  function renderQaPanel(expectedEvent) {
    var SDK_EVENT_KEYS = { 'custom.track': true, 'ecommerce.track': true };

    var host = document.createElement('div');
    host.id = 'tracker-qa-panel-host';
    host.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:2147483647;';
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<style>' +
      PANEL_BASE_CSS +
      '.detail-label{padding:10px 20px 6px;color:#6f6762;font-size:10.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;border-top:1px solid #e4ddd6}' +
      '.detail{overflow-y:auto;padding:0 12px 12px;flex:1}' +
      '.status-row{display:flex;align-items:center;gap:9px;padding:8px;border-radius:12px;border-bottom:1px solid #e4ddd6;margin-bottom:2px}' +
      '.status-dot{width:7px;height:7px;border-radius:999px;flex:none}' +
      '.status-dot.waiting{background:#565e69;animation:pulse-dot 1.6s ease-out infinite}' +
      '.status-dot.connected{background:#3b9555}' +
      '.status-dot.disconnected{background:#d33a3c}' +
      '@keyframes pulse-dot{0%{box-shadow:0 0 0 0 rgba(86,94,105,.35)}70%{box-shadow:0 0 0 6px rgba(86,94,105,0)}100%{box-shadow:0 0 0 0 rgba(86,94,105,0)}}' +
      '.status-text{flex:1;font-size:12.5px;color:#2b2521;font-weight:600}' +
      '.status-time{flex:none;font-size:11px;color:#6f6762;font-variant-numeric:tabular-nums}' +
      '.row{display:flex;align-items:center;gap:9px;padding:8px 8px;border-radius:12px}' +
      '.row + .row{margin-top:2px}' +
      '.row.match{background:#e8f5ec}' +
      '.row-dot{width:7px;height:7px;border-radius:999px;background:#c8c2ba;flex:none}' +
      '.row.match .row-dot{background:#3b9555}' +
      '.row-text{flex:1;min-width:0;font-size:12.5px;color:#2b2521;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.row.match .row-text{color:#2d7a3e;font-weight:600}' +
      '.row-time{flex:none;font-size:11px;color:#6f6762;font-variant-numeric:tabular-nums}' +
      '.empty{padding:10px 8px;color:#6f6762;font-size:12.5px}' +
      '</style>' +
      '<div class="panel">' +
      '<button class="close" type="button" aria-label="Cerrar">×</button>' +
      '<div class="summary">' +
      '<div class="badge"><span class="pulse"></span></div>' +
      '<div class="headline">Esperando tu acción</div>' +
      '<div class="subtext">Usa la página como lo haría cualquier persona.</div>' +
      '</div>' +
      '<div class="detail-label">Actividad detectada</div>' +
      '<div class="detail">' +
      '<div class="status-row"><span class="status-dot waiting"></span><span class="status-text">Buscando SDK…</span><span class="status-time"></span></div>' +
      '<div class="empty">Todavía no vimos nada. Interactúa con la página para empezar.</div>' +
      '</div>' +
      '</div>';

    document.body.appendChild(host);

    var badgeEl = shadow.querySelector('.badge');
    var headlineEl = shadow.querySelector('.headline');
    var subtextEl = shadow.querySelector('.subtext');
    var detailEl = shadow.querySelector('.detail');
    var statusDot = shadow.querySelector('.status-dot');
    var statusText = shadow.querySelector('.status-text');
    var statusTime = shadow.querySelector('.status-time');
    var closeButton = shadow.querySelector('.close');
    var seenCount = 0;
    var matched = false;
    var sdkConnected = false;
    var intervalId = setInterval(poll, 300);

    setTimeout(function () {
      if (!sdkConnected) {
        statusDot.className = 'status-dot disconnected';
        statusText.textContent = 'SDK no detectado';
      }
    }, 3000);

    closeButton.addEventListener('click', function () {
      clearInterval(intervalId);
      host.remove();
    });

    function poll() {
      var layer = global.dataLayer || [];
      if (layer.length <= seenCount) return;
      var newEntries = layer.slice(seenCount);
      seenCount = layer.length;

      for (var i = 0; i < newEntries.length; i++) {
        var entry = newEntries[i];
        if (!entry || typeof entry !== 'object' || !entry.event) continue;

        if (entry.event === 'tracker.ready' && !sdkConnected) {
          sdkConnected = true;
          statusDot.className = 'status-dot connected';
          statusText.textContent = 'SDK conectado';
          statusTime.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          continue;
        }

        if (!SDK_EVENT_KEYS[entry.event]) continue;

        var isMatch = entry.event_name === expectedEvent;
        renderRow(entry, isMatch);
        if (isMatch && !matched) {
          matched = true;
          badgeEl.className = 'badge matched';
          badgeEl.innerHTML =
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#3b9555" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>';
          headlineEl.textContent = '¡Listo!';
          headlineEl.style.color = '#3b9555';
          subtextEl.textContent = 'El evento se registró correctamente.';
        }
      }
    }

    function renderRow(entry, isMatch) {
      var placeholder = detailEl.querySelector('.empty');
      if (placeholder) placeholder.remove();
      var row = document.createElement('div');
      row.className = isMatch ? 'row match' : 'row';
      var dot = document.createElement('span');
      dot.className = 'row-dot';
      var text = document.createElement('span');
      text.className = 'row-text';
      text.textContent = entry.event_name || entry.event;
      var time = document.createElement('span');
      time.className = 'row-time';
      time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      row.appendChild(dot);
      row.appendChild(text);
      row.appendChild(time);
      detailEl.insertBefore(row, detailEl.firstChild);
      var rows = detailEl.querySelectorAll('.row');
      for (var j = 25; j < rows.length; j++) rows[j].remove();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // SELECCIÓN VISUAL ASISTIDA (`tracker_pick`) — plan B cuando el sitio
  // bloquea la automatización, tanto para ENCONTRAR sección/elemento antes
  // de que exista un tag (`purpose: 'discover'`) como para VALIDAR un
  // EventConfig ya armado (`purpose: 'validate'`, reemplaza Preview 1). Ver
  // ARCHITECTURE.md, junto a QA manual. El link es autocontenido, igual que
  // `tracker_qa` — nunca pide nada al backend antes de terminar.
  // ═══════════════════════════════════════════════════════════════════════

  // Construido sobre PANEL_BASE_CSS (misma paleta/tipografía/estructura que
  // renderQaPanel) — solo suma lo que este panel tiene de propio: acciones
  // (botones) donde el de QA manual tiene un log de actividad.
  var PICK_PANEL_CSS =
    PANEL_BASE_CSS +
    '.actions{padding:12px 16px 16px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:8px;border-top:1px solid #e4ddd6}' +
    '.actions:empty{display:none}' +
    '.btn{border:0;border-radius:12px;padding:10px 14px;font-size:13px;font-weight:600;cursor:pointer;width:100%}' +
    '.btn-primary{background:#565e69;color:#fdf8f1}' +
    '.btn-primary:hover{background:#3f4955}' +
    '.btn-primary:disabled{opacity:.6;cursor:default}' +
    '.btn-secondary{background:#f0eae4;color:#2b2521}' +
    '.btn-secondary:hover{background:#e4ddd3}' +
    '.chip{background:#fff;border:1px solid #e4ddd6;border-radius:12px;padding:10px 12px;font-size:12.5px;color:#2b2521;text-align:center}' +
    '.chip b{color:#2b2521}';

  function mountPickPanel() {
    var host = document.createElement('div');
    host.id = 'tracker-pick-panel-host';
    host.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:2147483647;';
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<style>' + PICK_PANEL_CSS + '</style>' +
      '<div class="panel">' +
      '<button class="close" type="button" aria-label="Cerrar">×</button>' +
      '<div class="summary">' +
      '<div class="badge"><span class="pulse"></span></div>' +
      '<div class="headline"></div>' +
      '<div class="subtext"></div>' +
      '</div>' +
      '<div class="actions"></div>' +
      '</div>';
    document.body.appendChild(host);
    // Cada modo (selector/escucha/validar) registra acá su propia limpieza
    // (listeners de página, intervals, parches de fetch/XHR) — cerrar el
    // panel a la mitad NUNCA debe dejar nada corriendo de fondo. Bug real
    // encontrado: sin esto, cerrar el panel en medio de "Elige una
    // sección" dejaba los listeners de mousemove/click (con
    // preventDefault+stopPropagation en CADA clic) activos para siempre,
    // rompiendo el sitio del cliente hasta recargar la página.
    var onCloseFn = null;
    shadow.querySelector('.close').addEventListener('click', function () {
      if (onCloseFn) onCloseFn();
      host.remove();
    });
    return {
      host: host,
      shadow: shadow,
      onClose: function (fn) {
        onCloseFn = fn;
      },
    };
  }

  function setPickHeader(shadow, headline, subtext) {
    shadow.querySelector('.headline').textContent = headline;
    shadow.querySelector('.subtext').textContent = subtext || '';
  }

  /** Verde + check cuando ya hay algo para confirmar, ámbar + pulso mientras se sigue esperando — mismo lenguaje visual que el badge de renderQaPanel. */
  function setPickBadge(shadow, matched) {
    var badge = shadow.querySelector('.badge');
    if (matched) {
      badge.className = 'badge matched';
      badge.innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#3b9555" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>';
    } else {
      badge.className = 'badge';
      badge.innerHTML = '<span class="pulse"></span>';
    }
  }

  /**
   * Calcula selector + tag de un elemento — misma lógica y misma jerarquía
   * de identificadores que `analyzeElement` en `apps/backend/src/browser/
   * runner.ts` (id → primer atributo data- → aria-label → tag+clase →
   * nth-of-type), portada acá porque ya era JS puro sin dependencias de
   * Node/Playwright. Mantener las dos en sync si una cambia.
   */
  function analyzePickElement(el) {
    function ownClasses(node) {
      return (node.className && typeof node.className === 'string' ? node.className : '').trim().split(/\s+/).filter(Boolean);
    }
    function firstDataAttribute(node) {
      for (var i = 0; i < node.attributes.length; i++) {
        var attr = node.attributes[i];
        if (attr.name.indexOf('data-') === 0) return attr;
      }
      return null;
    }
    function describeStep(node) {
      if (node.id) return '#' + node.id;
      var dataAttr = firstDataAttribute(node);
      if (dataAttr) return '[' + dataAttr.name + '="' + dataAttr.value + '"]';
      var ariaLabel = node.getAttribute('aria-label');
      if (ariaLabel) return '[aria-label="' + ariaLabel + '"]';
      var tag = node.tagName.toLowerCase();
      var classes = ownClasses(node);
      if (classes.length > 0) return tag + '.' + classes[0];
      var parent = node.parentElement;
      if (!parent) return tag;
      var siblings = [];
      for (var i = 0; i < parent.children.length; i++) {
        if (parent.children[i].tagName === node.tagName) siblings.push(parent.children[i]);
      }
      var index = siblings.indexOf(node) + 1;
      return tag + ':nth-of-type(' + index + ')';
    }
    var path = [];
    var current = el;
    while (current) {
      var step = describeStep(current);
      path.unshift(step);
      if (step.charAt(0) === '#') break;
      current = current.parentElement;
    }
    return { tagName: el.tagName.toLowerCase(), individualSelector: path.join(' > ') };
  }

  /** Nunca HTML crudo — solo tag/id/clases/atributos data- y texto, acotado. */
  function describePickNode(el) {
    var attrs = {};
    var hasAttrs = false;
    for (var i = 0; i < el.attributes.length; i++) {
      var attr = el.attributes[i];
      if (attr.name.indexOf('data-') === 0) {
        attrs[attr.name] = String(attr.value).slice(0, 200);
        hasAttrs = true;
      }
    }
    var classes = (el.className && typeof el.className === 'string' ? el.className : '').trim();
    var text = (el.textContent || '').trim().slice(0, 150);
    var node = { tagName: el.tagName.toLowerCase() };
    if (el.id) node.id = el.id;
    if (classes) node.classes = classes.split(/\s+/).slice(0, 10);
    if (text) node.text = text;
    if (hasAttrs) node.attributes = attrs;
    return node;
  }

  /** Lista acotada de la sección + sus descendientes relevantes — nunca el HTML crudo completo. */
  function describeSection(sectionEl, cap) {
    cap = cap || 30;
    var nodes = [describePickNode(sectionEl)];
    var all = sectionEl.querySelectorAll('*');
    for (var i = 0; i < all.length && nodes.length < cap; i++) {
      nodes.push(describePickNode(all[i]));
    }
    return nodes;
  }

  function walkUpFrom(el, n) {
    var node = el;
    for (var i = 0; i < n && node.parentElement; i++) node = node.parentElement;
    return node;
  }

  var PICK_HIGHLIGHT_ATTR = 'data-tracker-pick-highlight';
  var PICK_HIGHLIGHT_STYLE_ID = 'tracker-pick-highlight-style';

  // `color` opcional: gris (default) mientras se está eligiendo, rojo en el
  // paso de captura de evidencia (mismo tono que usa la captura automática
  // del lado de Playwright, ver runner.ts) — distingue visualmente "todavía
  // decidiendo" de "esto es lo que quedó marcado para la foto".
  function highlightPick(el, color) {
    clearPickHighlight();
    if (!el || el === document.body || el === document.documentElement) return;
    el.setAttribute(PICK_HIGHLIGHT_ATTR, 'true');
    var outlineColor = color || '#565e69';
    var style = document.createElement('style');
    style.id = PICK_HIGHLIGHT_STYLE_ID;
    style.textContent =
      '[' + PICK_HIGHLIGHT_ATTR + ']{outline:3px solid ' + outlineColor + ' !important;outline-offset:2px !important;' +
      'background:rgba(86,94,105,.08) !important;}';
    document.head.appendChild(style);
  }

  function clearPickHighlight() {
    var prev = document.querySelector('[' + PICK_HIGHLIGHT_ATTR + ']');
    if (prev) prev.removeAttribute(PICK_HIGHLIGHT_ATTR);
    var style = document.getElementById(PICK_HIGHLIGHT_STYLE_ID);
    if (style) style.parentNode.removeChild(style);
  }

  /**
   * Paso final compartido por los 3 modos — plantilla fija en palabras
   * simples (el panel no tiene forma de pedirle al chat una frase mejor en
   * este instante, ver ARCHITECTURE.md). `onBack` presente = "Volver a
   * elegir" (modo selector); ausente = "Cerrar" (modo validar/escucha, no
   * hay nada que re-elegir).
   */
  // `screenshot` (opcional, base64 sin el prefijo data:) viaja SIEMPRE como
  // campo hermano de `result`, nunca anidado adentro — `result` es lo que
  // termina pegado como texto en un mensaje del chat (ver
  // ARCHITECTURE.md/plan de evidencia visual), así que la imagen no puede
  // vivir ahí sin inflar tokens en cada turno siguiente.
  function renderConfirmStep(shadow, host, summaryHtml, result, submitUrl, onBack, screenshot) {
    setPickHeader(shadow, 'Confirmar selección', '');
    setPickBadge(shadow, true);
    var actionsEl = shadow.querySelector('.actions');
    actionsEl.innerHTML =
      '<div class="chip">' + summaryHtml + '</div>' +
      '<button class="btn btn-primary" type="button" id="pick-confirm">Confirmar y enviar al chat</button>' +
      '<button class="btn btn-secondary" type="button" id="pick-secondary">' +
      (onBack ? 'Volver a elegir' : 'Cerrar') +
      '</button>' +
      '<p class="hint" id="pick-status"></p>';

    shadow.querySelector('#pick-confirm').addEventListener('click', function () {
      var confirmBtn = shadow.querySelector('#pick-confirm');
      var secondaryBtn = shadow.querySelector('#pick-secondary');
      var statusEl = shadow.querySelector('#pick-status');
      confirmBtn.setAttribute('disabled', 'true');
      statusEl.textContent = 'Enviando…';
      var body = screenshot ? { result: result, screenshot: screenshot } : { result: result };
      if (activePickProof) {
        body.payload = activePickProof.payload;
        body.signature = activePickProof.signature;
        body.keyId = activePickProof.keyId;
      }
      fetch(submitUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
        .then(function (res) {
          if (!res.ok) throw new Error('respuesta no OK');
          statusEl.textContent = 'Listo. Ya puedes cerrar esta pestaña.';
          if (secondaryBtn) secondaryBtn.parentNode.removeChild(secondaryBtn);
        })
        .catch(function () {
          statusEl.textContent = 'No se pudo enviar. Inténtalo de nuevo.';
          confirmBtn.removeAttribute('disabled');
        });
    });

    shadow.querySelector('#pick-secondary').addEventListener('click', function () {
      if (onBack) {
        onBack();
      } else {
        host.remove();
      }
    });
  }

  var DISCOVERY_EVIDENCE_MARGIN_PX = 120;

  /**
   * Vista amplia con resaltado del elemento marcado — captura REAL de
   * pantalla (getDisplayMedia), nunca una librería de DOM-a-imagen: más
   * fiel (fuentes web, imágenes cross-origin, iframes) y no suma peso al
   * SDK (decisión evaluada y confirmada, ver plan de evidencia visual). El
   * permiso se pide una sola vez; los tracks del stream se detienen apenas
   * se tiene el frame, no se mantiene la pestaña "compartida" ni un
   * instante más de lo necesario.
   */
  function captureDiscoveryEvidence(targetEl) {
    if (!global.navigator || !global.navigator.mediaDevices || !global.navigator.mediaDevices.getDisplayMedia) {
      return Promise.reject(new Error('getDisplayMedia no disponible'));
    }
    targetEl.scrollIntoView({ block: 'center' });
    return global.navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' } }).then(function (stream) {
      var video = document.createElement('video');
      video.muted = true;
      video.srcObject = stream;
      return video.play().then(function () {
        return new Promise(function (resolve) {
          if (video.readyState >= 2) {
            resolve();
            return;
          }
          video.onloadeddata = function () {
            resolve();
          };
        });
      }).then(function () {
        var frameCanvas = document.createElement('canvas');
        frameCanvas.width = video.videoWidth;
        frameCanvas.height = video.videoHeight;
        frameCanvas.getContext('2d').drawImage(video, 0, 0, frameCanvas.width, frameCanvas.height);

        // Corta el permiso de compartir de inmediato — ya se tiene el frame.
        stream.getTracks().forEach(function (track) {
          track.stop();
        });

        // La resolución capturada no siempre es 1:1 con los px de CSS
        // (devicePixelRatio, escalado del picker de "esta pestaña").
        var rect = targetEl.getBoundingClientRect();
        var scaleX = frameCanvas.width / global.innerWidth;
        var scaleY = frameCanvas.height / global.innerHeight;
        var marginX = DISCOVERY_EVIDENCE_MARGIN_PX * scaleX;
        var marginY = DISCOVERY_EVIDENCE_MARGIN_PX * scaleY;
        var sx = Math.max(0, rect.left * scaleX - marginX);
        var sy = Math.max(0, rect.top * scaleY - marginY);
        var sw = Math.min(frameCanvas.width - sx, rect.width * scaleX + marginX * 2);
        var sh = Math.min(frameCanvas.height - sy, rect.height * scaleY + marginY * 2);

        var cropCanvas = document.createElement('canvas');
        cropCanvas.width = sw;
        cropCanvas.height = sh;
        cropCanvas.getContext('2d').drawImage(frameCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

        return cropCanvas.toDataURL('image/png').split(',')[1];
      });
    });
  }

  /**
   * Paso obligatorio (nunca se salta en silencio, pedido explícito) entre
   * marcar el elemento/sección y confirmar el envío — EXCLUSIVO de purpose
   * 'discover'. Resaltado en rojo (mismo tono que la captura automática del
   * lado de Playwright, ver runner.ts) para distinguirlo del gris de "todavía
   * decidiendo" que usan los pasos de marcado.
   */
  function renderEvidenceStep(shadow, targetEl, onCaptured, onBack) {
    highlightPick(targetEl, '#d33a3c');
    setPickHeader(shadow, 'Selecciona esto para evidencia', 'Vas a compartir esta pestaña una sola vez para guardar una foto de referencia.');
    setPickBadge(shadow, false);
    var actionsEl = shadow.querySelector('.actions');
    actionsEl.innerHTML =
      '<button class="btn btn-primary" type="button" id="pick-capture">Capturar pantalla</button>' +
      '<button class="btn btn-secondary" type="button" id="pick-evidence-back">Volver a elegir</button>' +
      '<p class="hint" id="pick-evidence-status"></p>';

    shadow.querySelector('#pick-evidence-back').addEventListener('click', function () {
      clearPickHighlight();
      onBack();
    });

    shadow.querySelector('#pick-capture').addEventListener('click', function () {
      var captureBtn = shadow.querySelector('#pick-capture');
      var statusEl = shadow.querySelector('#pick-evidence-status');
      captureBtn.setAttribute('disabled', 'true');
      statusEl.textContent = 'Elige esta pestaña en el permiso del navegador…';
      captureDiscoveryEvidence(targetEl)
        .then(function (screenshot) {
          clearPickHighlight();
          onCaptured(screenshot);
        })
        .catch(function () {
          statusEl.textContent = 'No se pudo capturar. Inténtalo de nuevo.';
          captureBtn.removeAttribute('disabled');
        });
    });
  }

  /**
   * Modo selector (triggerType click/view) — siempre 2 pasos de marcado, en
   * este orden fijo: 1) la sección, 2) el elemento adentro. Si la sección
   * marcada no tiene ningún elemento adentro (un botón simple, un link
   * suelto), no hay nada que distinguir: se saltea el paso 2 directo. Si sí
   * hay algo adentro, el paso 2 ofrece las 2 formas de resolverlo al mismo
   * tiempo, nunca una detrás de la otra: los botones "Cualquier clic"/
   * "Elemento puntual" para decidirlo de una, y en paralelo el resaltado con
   * el mouse ya activo por si la persona prefiere hacer clic directo sobre
   * el elemento que quiere en la página.
   */
  function startSectionPicker(payload, panel) {
    var shadow = panel.shadow;
    var host = panel.host;
    var depthOffset = 2;
    var lastRawTarget = null;
    var lockedSection = null;
    var phase = 'hover-section';

    function isInsidePanel(e) {
      return host.contains(e.target);
    }

    function onMouseMove(e) {
      if (isInsidePanel(e)) return;
      lastRawTarget = e.target;
      if (phase === 'hover-section') {
        highlightPick(walkUpFrom(lastRawTarget, depthOffset));
      } else if (phase === 'hover-element') {
        if (lockedSection && lockedSection.contains(lastRawTarget)) {
          highlightPick(lastRawTarget);
        } else {
          clearPickHighlight();
        }
      }
    }

    function onClickCapture(e) {
      if (isInsidePanel(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (phase === 'hover-section') {
        lockedSection = walkUpFrom(e.target, depthOffset);
        clearPickHighlight();
        if (lockedSection.children.length === 0) {
          document.removeEventListener('mousemove', onMouseMove, true);
          document.removeEventListener('click', onClickCapture, true);
          finishPick(lockedSection);
        } else {
          phase = 'hover-element';
          renderHoverElementPhase();
        }
      } else if (phase === 'hover-element') {
        if (!lockedSection || !lockedSection.contains(e.target)) return;
        clearPickHighlight();
        document.removeEventListener('mousemove', onMouseMove, true);
        document.removeEventListener('click', onClickCapture, true);
        finishPick(e.target);
      }
    }

    function renderHoverSectionPhase() {
      setPickHeader(shadow, 'Elige una sección', 'Mueve el mouse para resaltar un bloque, ajusta su tamaño y haz clic para confirmarlo.');
      shadow.querySelector('.actions').innerHTML =
        '<button class="btn btn-secondary" type="button" id="pick-shrink">− Achicar</button>' +
        '<button class="btn btn-secondary" type="button" id="pick-grow">+ Agrandar</button>';
      shadow.querySelector('#pick-shrink').addEventListener('click', function () {
        depthOffset = Math.max(0, depthOffset - 1);
        if (lastRawTarget) highlightPick(walkUpFrom(lastRawTarget, depthOffset));
      });
      shadow.querySelector('#pick-grow').addEventListener('click', function () {
        depthOffset = depthOffset + 1;
        if (lastRawTarget) highlightPick(walkUpFrom(lastRawTarget, depthOffset));
      });
    }

    function renderHoverElementPhase() {
      setPickHeader(shadow, 'Elige el elemento', 'Elige una opción o haz clic directo sobre el elemento en la página.');
      shadow.querySelector('.actions').innerHTML =
        '<button class="btn btn-primary" type="button" id="pick-scope-whole">Cualquier clic</button>' +
        '<button class="btn btn-secondary" type="button" id="pick-scope-element">Elemento puntual</button>';
      shadow.querySelector('#pick-scope-whole').addEventListener('click', function () {
        clearPickHighlight();
        document.removeEventListener('mousemove', onMouseMove, true);
        document.removeEventListener('click', onClickCapture, true);
        finishPick(lockedSection);
      });
    }

    function finishPick(lockedElement) {
      var sectionAnalysis = analyzePickElement(lockedSection);
      var wholeSection = lockedElement === lockedSection;
      var result = {
        kind: 'section',
        scope: wholeSection ? 'whole-section' : 'specific-element',
        triggerType: payload.triggerType,
        section: { tagName: sectionAnalysis.tagName, selector: sectionAnalysis.individualSelector, context: describeSection(lockedSection) },
      };
      var summary;
      if (wholeSection) {
        summary = 'Cualquier clic dentro de <b>' + escapeHtml(sectionAnalysis.tagName) + '</b>.';
      } else {
        var elementAnalysis = analyzePickElement(lockedElement);
        var elementText = (lockedElement.textContent || '').trim().slice(0, 80);
        result.element = { tagName: elementAnalysis.tagName, selector: elementAnalysis.individualSelector, text: elementText };
        summary = 'Clics en <b>' + escapeHtml(elementText || elementAnalysis.tagName) + '</b>.';
      }

      var onBackToPicking = function () {
        phase = 'hover-section';
        lockedSection = null;
        renderHoverSectionPhase();
        document.addEventListener('mousemove', onMouseMove, true);
        document.addEventListener('click', onClickCapture, true);
      };

      // Paso de evidencia obligatorio EXCLUSIVO de purpose 'discover' — nunca
      // en 'validate', y nunca en QA (ver plan de evidencia visual). Recién
      // con la foto en mano se pasa a confirmar/enviar.
      if (payload.purpose === 'discover') {
        renderEvidenceStep(shadow, lockedElement, function (screenshot) {
          renderConfirmStep(shadow, host, summary, result, payload.submitUrl, onBackToPicking, screenshot);
        }, onBackToPicking);
      } else {
        renderConfirmStep(shadow, host, summary, result, payload.submitUrl, onBackToPicking);
      }
    }

    panel.onClose(function () {
      clearPickHighlight();
      document.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('click', onClickCapture, true);
    });

    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('click', onClickCapture, true);
    renderHoverSectionPhase();
  }

  /** Instantánea liviana de todo el storage — solo para detectar QUÉ cambió, nunca se manda completa. */
  function snapshotPickStorage() {
    var snap = { localStorage: {}, sessionStorage: {}, cookie: getCookieString() };
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        snap.localStorage[key] = localStorage.getItem(key);
      }
    } catch (e) {}
    try {
      for (var j = 0; j < sessionStorage.length; j++) {
        var key2 = sessionStorage.key(j);
        snap.sessionStorage[key2] = sessionStorage.getItem(key2);
      }
    } catch (e) {}
    return snap;
  }

  function diffPickStorage(prev, current) {
    if (prev.cookie !== current.cookie) return { storageType: 'cookie', key: '(cookie)' };
    var types = ['localStorage', 'sessionStorage'];
    for (var t = 0; t < types.length; t++) {
      var type = types[t];
      for (var key in current[type]) {
        if (current[type][key] !== prev[type][key]) {
          return { storageType: type, key: key, value: String(current[type][key]).slice(0, 200) };
        }
      }
    }
    return null;
  }

  /** Modo escucha (form-submit/storage-change/network/postmessage) — nunca hay nada para marcar con el mouse, se detecta pasivamente la primera ocurrencia. */
  function startListenPicker(payload, panel) {
    var shadow = panel.shadow;
    var host = panel.host;
    var resolved = false;
    var teardownFns = [];

    function teardown() {
      for (var i = 0; i < teardownFns.length; i++) teardownFns[i]();
    }

    panel.onClose(function () {
      resolved = true;
      teardown();
    });

    function finish(detail, summaryHtml) {
      if (resolved) return;
      resolved = true;
      teardown();
      renderConfirmStep(shadow, host, summaryHtml, { kind: 'listen', triggerType: payload.triggerType, detail: detail }, payload.submitUrl, null);
    }

    if (payload.triggerType === 'form-submit') {
      var submitHandler = function (e) {
        if (host.contains(e.target)) return;
        // Frena ESTE envío para dar tiempo a confirmar — nunca capturamos
        // los valores reales que la persona tipeó, solo los nombres de los
        // campos (privacidad: es el sitio real de un cliente).
        e.preventDefault();
        var form = e.target;
        var fieldNames = [];
        if (form && form.elements) {
          for (var i = 0; i < form.elements.length; i++) {
            if (form.elements[i].name) fieldNames.push(form.elements[i].name);
          }
        }
        var analysis = form ? analyzePickElement(form) : null;
        finish(
          { selector: analysis ? analysis.individualSelector : null, fieldNames: fieldNames },
          'Envío del formulario' + (analysis ? ' (' + escapeHtml(analysis.tagName) + ')' : '') + ', campos: ' + escapeHtml(fieldNames.join(', ') || 'sin nombre') + '.'
        );
      };
      document.addEventListener('submit', submitHandler, true);
      teardownFns.push(function () {
        document.removeEventListener('submit', submitHandler, true);
      });
    } else if (payload.triggerType === 'storage-change') {
      var lastSnapshot = snapshotPickStorage();
      var storageIntervalId = setInterval(function () {
        var current = snapshotPickStorage();
        var changed = diffPickStorage(lastSnapshot, current);
        lastSnapshot = current;
        if (changed) finish(changed, 'Cambio detectado en ' + escapeHtml(changed.storageType) + ': "' + escapeHtml(changed.key) + '".');
      }, 500);
      teardownFns.push(function () {
        clearInterval(storageIntervalId);
      });
    } else if (payload.triggerType === 'network') {
      var originalFetch = global.fetch;
      var originalXHROpen = global.XMLHttpRequest && global.XMLHttpRequest.prototype.open;
      var originalXHRSend = global.XMLHttpRequest && global.XMLHttpRequest.prototype.send;
      global.fetch = function () {
        var args = arguments;
        var url = String(args[0]);
        var promise = originalFetch.apply(this, args);
        promise.then(function (res) {
          finish({ url: url, method: (args[1] && args[1].method) || 'GET', status: res.status }, 'Llamada de red a: ' + escapeHtml(url));
        }, function () {});
        return promise;
      };
      if (global.XMLHttpRequest) {
        global.XMLHttpRequest.prototype.open = function (method, url) {
          this._trackerPickUrl = url;
          this._trackerPickMethod = method;
          return originalXHROpen.apply(this, arguments);
        };
        global.XMLHttpRequest.prototype.send = function () {
          var xhr = this;
          this.addEventListener('load', function () {
            finish({ url: xhr._trackerPickUrl, method: xhr._trackerPickMethod, status: xhr.status }, 'Llamada de red a: ' + escapeHtml(xhr._trackerPickUrl));
          });
          return originalXHRSend.apply(this, arguments);
        };
      }
      teardownFns.push(function () {
        global.fetch = originalFetch;
        if (global.XMLHttpRequest) {
          global.XMLHttpRequest.prototype.open = originalXHROpen;
          global.XMLHttpRequest.prototype.send = originalXHRSend;
        }
      });
    } else if (payload.triggerType === 'postmessage') {
      var messageHandler = function (e) {
        var preview;
        try {
          preview = JSON.stringify(e.data).slice(0, 300);
        } catch (err) {
          preview = String(e.data).slice(0, 300);
        }
        finish({ origin: e.origin, dataPreview: preview }, 'Mensaje recibido desde: ' + escapeHtml(e.origin) + '.');
      };
      global.addEventListener('message', messageHandler);
      teardownFns.push(function () {
        global.removeEventListener('message', messageHandler);
      });
    }
  }

  /**
   * Mismo algoritmo que `toSnakeCase` del despacho (pieza 1) — duplicado a
   * propósito: esta pieza (engine + paneles) corre en su propia IIFE, sin
   * acceso a las funciones internas de la primera. Necesario para comparar
   * contra `entry.event_name` tal como lo deja `dispatch()` (out.event_name
   * = toSnakeCase(name)) — comparar solo contra `entry.event` (el tipo
   * genérico 'custom.track'/'ecommerce.track') daba un falso positivo real:
   * cualquier OTRO evento del sitio que dispare mientras se espera hacía
   * que la validación reportara "pasó" sin ser el evento correcto.
   */
  function pickToSnakeCase(str) {
    if (!str) return '';
    var lower = String(str).toLowerCase().trim();
    var diacritics = 'àáâãäåòóôõöøèéêëðçìíîïùúûüñšÿýž';
    var ascii = 'aaaaaaooooooeeeeeciiiiuuuunsyyz';
    var result = '';
    var lastWasSeparator = false;
    for (var i = 0; i < lower.length; i++) {
      var ch = lower.charAt(i);
      var idx = diacritics.indexOf(ch);
      if (idx !== -1) ch = ascii.charAt(idx);
      if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
        result += ch;
        lastWasSeparator = false;
      } else if ((ch === ' ' || ch === '-' || ch === '_') && !lastWasSeparator && result.length > 0) {
        result += '_';
        lastWasSeparator = true;
      }
    }
    if (result.length > 0 && result.charAt(result.length - 1) === '_') {
      result = result.substring(0, result.length - 1);
    }
    return result;
  }

  /** Modo validar (purpose: 'validate') — reemplaza Preview 1 cuando está bloqueado; mismo mecanismo que QA manual (registerEvent + observar el dataLayer), pero el resultado se manda de vuelta en vez de solo mostrarse. */
  function startValidatePicker(payload, panel) {
    var shadow = panel.shadow;
    var host = panel.host;
    setPickHeader(shadow, 'Validando el evento', '');
    shadow.querySelector('.actions').innerHTML = '<p class="hint">No hace falta que hagas nada. Estamos mirando la página.</p>';

    if (payload.draftEventConfig && global.tracker && typeof global.tracker.registerEvent === 'function') {
      try {
        global.tracker.registerEvent(payload.draftEventConfig);
      } catch (e) {
        // El registro en sí nunca debe romper la página real.
      }
    }

    var expectedDispatchType = payload.draftEventConfig && payload.draftEventConfig.eventType === 'ecommerce' ? 'ecommerce.track' : 'custom.track';
    var expectedEventName = payload.draftEventConfig && pickToSnakeCase(payload.draftEventConfig.name);
    var seenCount = 0;
    var intervalId = null;
    panel.onClose(function () {
      clearInterval(intervalId);
    });
    intervalId = setInterval(function () {
      var layer = global.dataLayer || [];
      if (layer.length <= seenCount) return;
      var newEntries = layer.slice(seenCount);
      seenCount = layer.length;
      for (var i = 0; i < newEntries.length; i++) {
        var entry = newEntries[i];
        var matches = entry && typeof entry === 'object' && entry.event === expectedDispatchType && (!expectedEventName || entry.event_name === expectedEventName);
        if (matches) {
          clearInterval(intervalId);
          renderConfirmStep(
            shadow,
            host,
            'El evento llegó correctamente al dataLayer.',
            { kind: 'validate', passed: true, observedEvent: entry },
            payload.submitUrl,
            null
          );
          return;
        }
      }
    }, 300);
  }

  function initManualPickOverlay() {
    try {
      var params = new URLSearchParams(global.location.search);
      var encoded = params.get('tracker_pick');
      if (!encoded) return;

      var envelope = JSON.parse(base64UrlDecode(encoded));
      // Mismo contrato que tracker_qa: `{ p: payload, s: firma }`. Un payload
      // suelto (formato viejo, sin firma) se rechaza — sin firma, cualquiera
      // puede armar el link y registrar un evento falso (un `purchase` con
      // valor alto, por ejemplo) en el sitio real de un cliente.
      if (!envelope || !envelope.p || typeof envelope.s !== 'string') {
        warn('link de seleccion sin firma: ignorado');
        return;
      }
      // Copia de lo firmado tal como llego: el panel agrega campos al payload
      // (`submitUrl`) y el Worker vuelve a verificar la firma al recibir la seleccion.
      var signedPayload = JSON.stringify(envelope.p);

      verifyLinkSignature(envelope, 'seleccion').then(function (payload) {
        if (!payload || !payload.id || !payload.triggerType || !payload.purpose) return;

        // El destino del POST NO sale del payload: lo arma el SDK contra NUESTRO
        // backend. Antes viajaba como `submitUrl` dentro del link, asi que
        // cualquiera que armara ese link podia apuntarlo a su propio servidor y
        // exfiltrar lo que captura el panel (selectores, estructura, screenshot).
        // El `submitUrl` que todavia viene en el payload se ignora (se mantiene
        // por compatibilidad con versiones ya cacheadas del SDK).
        if (hasApiOrigin) {
          payload.submitUrl = API_ORIGIN + '/api/element-picks/' + encodeURIComponent(payload.id);
        } else if (SPACE_ORIGIN) {
          payload.submitUrl = SPACE_ORIGIN + '/qa/picks/' + encodeURIComponent(payload.id);
          activePickProof = { payload: JSON.parse(signedPayload), signature: envelope.s, keyId: envelope.k };
        } else {
          warn('falta el origen del verificador en el SDK: panel de seleccion no abierto');
          return;
        }

        var panel = mountPickPanel();
        if (payload.purpose === 'validate') {
          startValidatePicker(payload, panel);
        } else if (payload.triggerType === 'click' || payload.triggerType === 'view') {
          startSectionPicker(payload, panel);
        } else {
          setPickHeader(panel.shadow, 'Esperando la acción', '');
          panel.shadow.querySelector('.actions').innerHTML = '<p class="hint">Usa la página con normalidad. Detectamos la acción automáticamente.</p>';
          startListenPicker(payload, panel);
        }
      });
    } catch (e) {
      // Un parámetro de selección mal armado nunca debe interferir con el tracking real de la página.
    }
  }

  /** Lectura de cookie defensiva (misma politica que el core: nunca romper por storage/cookie bloqueados). */
  function getCookieString() {
    try {
      return document.cookie || '';
    } catch (e) {
      return '';
    }
  }

  // Bootstrap: el core ya verifico que la URL trae `tracker_qa=` o
  // `tracker_pick=`, y que `document.body` existe (y que su engine ya arranco,
  // asi que `window.tracker.registerEvent` existe cuando los overlays lo usan).
  // Cada init esta envuelto en su propio try/catch: un parametro mal armado no
  // puede afectar al tracking real.
  try {
    global.__trackingSdkQaVersion = QA_VERSION;
    var coreVersion = global.__trackingSdkVersion || 'desconocida';
    if (coreVersion !== QA_VERSION) {
      console.warn('[tracking-qa] version desalineada: modulo v' + QA_VERSION + ', core v' + coreVersion);
    } else {
      // Esta es la unica linea extra que agrega el modulo, y solo aparece
      // cuando la pagina se abrio con `tracker_qa=`/`tracker_pick=`: la visita
      // normal nunca lo descarga, asi que el contrato de "dos lineas" del core
      // sigue intacto para el visitante.
      console.log('[tracking-qa] activado v' + QA_VERSION + ' (core v' + coreVersion + ')');
    }
  } catch (e) {}

  initManualQaOverlay();
  initManualPickOverlay();
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this);
