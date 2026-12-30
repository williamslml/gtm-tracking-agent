/**
 * ============================================================================
 * Tracking SDK — window.tracker
 * ============================================================================
 *
 * Motor de eventos compartido y agnóstico de instalación: el mismo archivo
 * sirve cargado desde GTM (Custom HTML, trigger Initialization - All Pages),
 * desde el <head> del sitio o inyectado por cualquier otro medio. Cargarlo
 * dos veces es un no-op (gana la primera carga). Por consola deja
 * una de dos líneas: `activado` cuando el engine queda en pie, y `carga
 * duplicada ignorada` cuando esta carga fue un no-op. Solo en la vista previa
 * de GTM puede sumar otra: el aviso de que hay una versión nueva.
 * Opcional: si la página llama a `window.tracker.*` desde HTML propio antes
 * de que este script cargue, el snippet de cola (`sdk/README.md`) encola esas
 * llamadas y acá se procesan al arrancar; sin snippet, nada cambia.
 * Dos piezas, en un solo archivo que se publica en npm y se sirve por jsDelivr:
 *
 *   1. DESPACHO — limpieza/normalización de datos y envío final al
 *      dataLayer (`track`/`ecommerce`). Se expone primero como
 *      `window.tracker`. El parámetro `user_id` (y solo él) se hashea a
 *      SHA-256 (hex) de forma automática y transparente en cualquier
 *      profundidad del payload, antes del push.
 *   2. ENGINE — delegación de eventos DOM, intercepción de red, multi-trigger
 *      (OR/AND/Sequence), MutationObserver, extracción de parámetros,
 *      filtros, deduplicación, storage. Guarda una referencia interna a la
 *      pieza de despacho (`_dispatcher`, capturada antes de pisar el global) y
 *      RESUELVE `window.tracker` a sí mismo — así `window.tracker.registerEvent`
 *      es lo único que necesita saber cada script de evento.
 *
 * Cada evento se registra con una sola llamada declarativa:
 *   window.tracker.registerEvent({ id, trigger, selector, parameters, ... });
 *
 * Toda la lógica de detección/extracción/filtros vive ACÁ — el script que
 * registra un evento puntual (el que vive en cada tag de GTM) es solo esa
 * config, nunca lógica de DOM escrita a mano. Sin chequeo de
 * document.readyState en esos scripts: el trigger del tag de GTM ya
 * garantiza el momento de ejecución. El engine arranca apenas se ejecuta
 * este script (no espera a DOMContentLoaded): lo que depende del DOM
 * (MutationObserver) se difiere hasta que exista
 * document.body.
 *
 * Versión: ver `__trackingSdkVersion`.
 * ============================================================================
 */

// ─── 1. DESPACHO — window.tracker.track / window.tracker.ecommerce ─────────
(function (global) {
  'use strict';

  if (global.__trackingSdkDispatcher) {
    try {
      console.warn(
        '[tracking-sdk] carga duplicada ignorada (ya activo: v' + (global.__trackingSdkVersion || 'desconocida') + ')'
      );
    } catch (e) {}
    return;
  }
  global.__trackingSdkDispatcher = true;
  global.__trackingSdkVersion = '2.4.1';

  var debug = global.__trackerDebug || false;
  var dedupCache = {};
  var dedupPruneTicks = 0;

  function isArray(value) {
    return Object.prototype.toString.call(value) === '[object Array]';
  }

  function getType(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (isArray(value)) return 'array';
    return typeof value;
  }

  function toSet(list) {
    var set = {};
    for (var i = 0; i < list.length; i++) set[list[i]] = true;
    return set;
  }

  // Campos que nunca se ponen en minúsculas (ids/referencias) — se limpian pero conservan su casing.
  var ID_FIELDS = toSet([
    'id',
    'item_id',
    'transaction_id',
    'sku',
    'ref',
    'postal_code',
    'zip',
    'coupon',
    'affiliation',
    'content_ids',
    'contents',
  ]);
  // Campos que se fuerzan a mayúsculas (códigos de moneda ISO).
  var CURRENCY_FIELDS = toSet(['currency']);
  // Caracteres no alfanuméricos permitidos en un valor normalizado.
  var ALLOWED_CHARS = toSet([' ', '.', ',', '-', '_', '(', ')', '/', '%', '&', "'", '"', ':', '+', '@', '?', '=', '#']);

  function log(message, data) {
    if (!debug) return;
    console.log('Tracker - SDK [' + message + ']', data || '');
  }

  /** Convierte a PascalCase (ej. 'mi evento' -> 'MiEvento'). */
  function toPascalCase(str) {
    if (!str) return '';
    var result = '';
    var capitalizeNext = true;
    var lower = str.trim().toLowerCase();
    for (var i = 0; i < lower.length; i++) {
      var ch = lower[i];
      var isSeparator = ch === ' ' || ch === '-' || ch === '_';
      if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
        if (capitalizeNext) {
          result += ch.toUpperCase();
          capitalizeNext = false;
        } else {
          result += ch;
        }
      } else if (isSeparator) {
        capitalizeNext = true;
      }
    }
    return result;
  }

  /** Convierte a snake_case (ej. 'Mi Evento' -> 'mi_evento'), sin diacríticos. */
  function toSnakeCase(str) {
    if (!str) return '';
    var lower = str.toLowerCase().trim();
    var result = '';
    var lastWasSeparator = false;
    var diacritics = 'àáâãäåòóôõöøèéêëðçìíîïùúûüñšÿýž';
    var ascii = 'aaaaaaooooooeeeeeciiiiuuuunsyyz';
    for (var i = 0; i < lower.length; i++) {
      var ch = lower[i];
      var idx = diacritics.indexOf(ch);
      if (idx !== -1) ch = ascii[idx];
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

  // Códigos ISO de moneda (los más usados) y símbolos con los que suele venir
  // un precio raspado de la página. La moneda es del EVENTO (o del tag
  // consumidor), nunca del VALOR: "USD 17" o "S/.20.50" tienen que llegar al
  // dataLayer como 17 y 20.5, no como el texto con la moneda pegada.
  var CURRENCY_SYMBOLS = [
    'US$',
    'R$',
    'MX$',
    'RD$',
    'C$',
    'S/.',
    'S/',
    'Bs.',
    'Bs',
    'Q.',
    '₡',
    '₲',
    '₴',
    '₹',
    '₩',
    '₪',
    '₺',
    '₫',
    '₱',
    '฿',
    '$',
    '€',
    '£',
    '¥',
    '¤',
  ];
  var CURRENCY_CODES = [
    'USD',
    'EUR',
    'GBP',
    'PEN',
    'MXN',
    'COP',
    'CLP',
    'ARS',
    'BRL',
    'JPY',
    'CAD',
    'AUD',
    'CHF',
    'CNY',
    'UYU',
    'PYG',
    'BOB',
    'VES',
    'GTQ',
    'HNL',
    'NIO',
    'CRC',
    'PAB',
    'DOP',
    'CUP',
    'SEK',
    'NOK',
    'DKK',
    'TRY',
    'INR',
    'KRW',
    'ILS',
    'THB',
    'VND',
    'PHP',
    'IDR',
    'MYR',
    'SGD',
    'HKD',
    'NZD',
    'ZAR',
    'RUB',
    'PLN',
    'CZK',
    'HUF',
    'RON',
    'UAH',
  ];

  /** Carácter que puede pegarle a un código de moneda sin ser parte de la misma palabra. */
  function isCurrencyBoundary(ch) {
    return (
      ch === ' ' ||
      ch === '.' ||
      ch === ',' ||
      ch === '/' ||
      ch === '(' ||
      ch === ')' ||
      ch === '-' ||
      ch === ':' ||
      ch === ';' ||
      ch === '+' ||
      (ch >= '0' && ch <= '9')
    );
  }

  /**
   * Saca símbolos y códigos ISO de moneda del texto ("US$ 1.234,56" → "1.234,56").
   * Los códigos se matchean como token completo (rodeados por un límite), así
   * que no se comen un "pen" dentro de otra palabra.
   */
  function stripCurrencyTokens(text) {
    var out = text;
    for (var i = 0; i < CURRENCY_SYMBOLS.length; i++) {
      out = out.split(CURRENCY_SYMBOLS[i]).join(' ');
    }
    var upper = out.toUpperCase();
    for (var j = 0; j < CURRENCY_CODES.length; j++) {
      var code = CURRENCY_CODES[j];
      var idx = upper.indexOf(code);
      while (idx !== -1) {
        var before = idx === 0 ? ' ' : upper.charAt(idx - 1);
        var after = idx + code.length >= upper.length ? ' ' : upper.charAt(idx + code.length);
        if (isCurrencyBoundary(before) && isCurrencyBoundary(after)) {
          out = out.slice(0, idx) + ' ' + out.slice(idx + code.length);
          upper = out.toUpperCase();
          idx = upper.indexOf(code, idx + 1);
        } else {
          idx = upper.indexOf(code, idx + 1);
        }
      }
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  /**
   * Convierte un string numérico a number sin asumir un locale fijo (el SDK
   * es un filtro: corrige lo que llegue mal formateado, no confía en que la
   * fuente ya venga limpia, sea data-attribute, texto visible o lo que sea).
   *
   * Antes de interpretar el número se quita la moneda (símbolo o código ISO):
   * es del evento, no del valor.
   *
   * Reglas, en orden:
   * 1. Si aparecen los dos separadores (. y ,): el que está más a la derecha
   *    es el decimal — "1.234,56" (EU) y "1,234.56" (US) dan el mismo
   *    resultado; el otro se descarta como agrupador de miles.
   * 2. Si aparece un solo tipo, más de una vez ("1.234.567" o "1,234,567"):
   *    es agrupador de miles, se descarta.
   * 3. Si aparece un solo tipo, una sola vez:
   *    - con 1, 2 o 4+ dígitos después → se trata como decimal.
   *    - con exactamente 3 dígitos después → único caso realmente ambiguo
   *      ("1.234" puede ser mil doscientos treinta y cuatro, o uno coma
   *      dos-tres-cuatro). Se asume agrupador de miles, por ser el caso más
   *      común en datos de e-commerce.
   */
  function smartParse(value) {
    if (getType(value) !== 'string') return value;
    var trimmed = value.trim();
    if (trimmed === '') return value;

    var sinMoneda = stripCurrencyTokens(trimmed);
    if (sinMoneda !== trimmed) {
      // Era sólo la moneda, sin ningún número: no hay valor que extraer (el
      // string vacío lo descarta `cleanSync`, así que no viaja "usd" suelto).
      // Un texto sin cifras sigue siendo un texto.
      if (!/\d/.test(sinMoneda)) return /^[\s.,/():;+-]*$/.test(sinMoneda) ? '' : value;
      trimmed = sinMoneda;
    }

    for (var i = 0; i < trimmed.length; i++) {
      var ch = trimmed.charAt(i);
      if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) return value;
    }
    var digitsOnly = '';
    for (var j = 0; j < trimmed.length; j++) {
      var c = trimmed.charAt(j);
      if ((c >= '0' && c <= '9') || c === '.' || c === ',') digitsOnly += c;
    }
    if (digitsOnly.length === 0) return value;

    var lastDot = digitsOnly.lastIndexOf('.');
    var lastComma = digitsOnly.lastIndexOf(',');
    var normalized;

    if (lastDot !== -1 && lastComma !== -1) {
      var decimalIsComma = lastComma > lastDot;
      var decimalChar = decimalIsComma ? ',' : '.';
      var thousandsChar = decimalIsComma ? '.' : ',';
      normalized = digitsOnly.split(thousandsChar).join('');
      normalized = normalized.split(decimalChar).join('.');
    } else {
      var onlyChar = lastDot !== -1 ? '.' : lastComma !== -1 ? ',' : null;
      if (!onlyChar) {
        normalized = digitsOnly;
      } else {
        var count = digitsOnly.split(onlyChar).length - 1;
        var lastIdx = digitsOnly.lastIndexOf(onlyChar);
        var digitsAfter = digitsOnly.length - lastIdx - 1;

        if (count > 1) {
          // Varios separadores: solo son agrupador de miles si TODOS los
          // grupos después del primero tienen 3 dígitos ("1.234.567"). Si no
          // ("1.2.3"), el valor no tiene un formato numérico reconocible y se
          // deja intacto, como antes — mejor un string crudo que un número
          // inventado.
          var groups = digitsOnly.split(onlyChar);
          for (var g = 1; g < groups.length; g++) {
            if (groups[g].length !== 3) return value;
          }
          normalized = groups.join('');
        } else if (digitsAfter === 3) {
          normalized = digitsOnly.split(onlyChar).join('');
        } else {
          normalized = digitsOnly.split(onlyChar).join('.');
        }
      }
    }

    if (normalized.length > 1 && normalized.charAt(0) === '0' && normalized.charAt(1) !== '.') return value;

    // Truncado a 2 decimales SOBRE EL TEXTO, no con aritmética de float: el
    // redondeo viejo ((100 * num) | 0) metía dos bugs reales — un artefacto de
    // coma flotante (1,234,567.89 → 1,234,567.88) y, para valores grandes, un
    // desborde del cast a 32 bits que devolvía un NEGATIVO (1234567.891 →
    // -10.972.624,84). Cortar el string es exacto para cualquier magnitud.
    var punto = normalized.indexOf('.');
    if (punto !== -1) normalized = normalized.substring(0, punto + 3);
    var num = 1 * normalized;
    return num !== num ? value : num;
  }

  /** Normaliza un string por tipo de campo: mayúsculas (currency) / minúsculas (resto, salvo ids), sin diacríticos, whitelist de caracteres, trunca a 500. */
  function normalizeVal(value, key) {
    if (getType(value) !== 'string') return value;
    var lowerKey = key ? key.toLowerCase() : '';
    // Un salto de línea separa palabras: quitarlo sin más las pegaría.
    var result = value.trim().replace(/\s+/g, ' ');
    if (CURRENCY_FIELDS[lowerKey]) {
      result = result.toUpperCase();
    } else if (!ID_FIELDS[lowerKey]) {
      result = result.toLowerCase();
    }
    var deaccented = '';
    var diacritics = 'àáâãäåòóôõöøèéêëðçìíîïùúûüñšÿýž';
    var ascii = 'aaaaaaooooooeeeeeciiiiuuuunsyyz';
    for (var i = 0; i < result.length; i++) {
      var ch = result.charAt(i);
      var idx = diacritics.indexOf(ch);
      deaccented += idx !== -1 ? ascii.charAt(idx) : ch;
    }
    result = deaccented;
    var filtered = '';
    for (var j = 0; j < result.length; j++) {
      var c = result.charAt(j);
      if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || ALLOWED_CHARS[c]) {
        filtered += c;
      }
    }
    result = filtered.trim();
    var words = result.split(' ');
    var cleanWords = [];
    for (var k = 0; k < words.length; k++) {
      if (words[k] !== '') cleanWords.push(words[k]);
    }
    result = cleanWords.join(' ');
    if (result.length === 0) return null;
    if (result.length > 500) {
      log('charLimit excedido, truncando key:' + (key || 'desconocido') + '(' + result.length + ' chars)');
      result = result.substring(0, 500);
    }
    return result;
  }

  /**
   * Codifica un string a bytes UTF-8 (sin depender de TextEncoder) — base de
   * la función hashing, autocontenida como el resto del despacho.
   */
  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        var low = str.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
          i++;
        }
      }
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code < 0x10000) {
        out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      } else {
        out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return out;
  }

  /**
   * SHA-256 síncrono y autónomo (sin Web Crypto, que es asíncrono y exige
   * contexto seguro — el SDK corre en sitios arbitrarios, algunos en http).
   * Devuelve el digest en hex minúsculas. Implementación determinística para
   * que el valor hasheado de un mismo `user_id` sea idéntico en cualquier
   * instalación del SDK.
   */
  function sha256Hex(str) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
      0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
      0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
      0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
      0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
      0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
      0xc67178f2,
    ];
    var bytes = utf8Bytes(str);
    var bitLenLo = (bytes.length * 8) >>> 0;
    var bitLenHi = Math.floor(bytes.length / 0x20000000);

    var padded = bytes.slice(0);
    padded.push(0x80);
    while (padded.length % 64 !== 56) padded.push(0);
    padded.push(
      (bitLenHi >>> 24) & 0xff,
      (bitLenHi >>> 16) & 0xff,
      (bitLenHi >>> 8) & 0xff,
      bitLenHi & 0xff,
      (bitLenLo >>> 24) & 0xff,
      (bitLenLo >>> 16) & 0xff,
      (bitLenLo >>> 8) & 0xff,
      bitLenLo & 0xff
    );

    var w = new Array(64);
    for (var idx = 0; idx < padded.length; idx += 64) {
      for (var t = 0; t < 16; t++) {
        w[t] =
          ((padded[idx + t * 4] << 24) |
            (padded[idx + t * 4 + 1] << 16) |
            (padded[idx + t * 4 + 2] << 8) |
            padded[idx + t * 4 + 3]) >>>
          0;
      }
      for (var t2 = 16; t2 < 64; t2++) {
        var s0 = rotr(w[t2 - 15], 7) ^ rotr(w[t2 - 15], 18) ^ (w[t2 - 15] >>> 3);
        var s1 = rotr(w[t2 - 2], 17) ^ rotr(w[t2 - 2], 19) ^ (w[t2 - 2] >>> 10);
        w[t2] = (w[t2 - 16] + s0 + w[t2 - 7] + s1) >>> 0;
      }
      var a = H[0],
        b = H[1],
        c = H[2],
        d = H[3],
        e = H[4],
        f = H[5],
        g = H[6],
        h = H[7];
      for (var j = 0; j < 64; j++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (h + S1 + ch + K[j] + w[j]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0;
      H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0;
      H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0;
      H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0;
      H[7] = (H[7] + h) >>> 0;
    }

    var hex = '';
    for (var u = 0; u < 8; u++) {
      var part = H[u].toString(16);
      while (part.length < 8) part = '0' + part;
      hex += part;
    }
    return hex;
  }

  function rotr(n, shift) {
    return (n >>> shift) | (n << (32 - shift));
  }

  /**
   * Limpieza recursiva de un valor antes de mandarlo al dataLayer:
   * descarta null/''/0/function/symbol/array-vacío/objeto-vacío, corta
   * referencias circulares, corta a profundidad 10, convierte TODAS las
   * keys de un objeto a snake_case, y normaliza cada valor primitivo
   * (ids se limpian sin bajar a minúscula, el resto sí).
   *
   * El key `user_id` (también `userId`/`userid`) es el ÚNICO caso con
   * tratamiento propio: su valor (texto o número) se hashea a SHA-256 antes
   * del push del evento y cualquier otro tipo se descarta — el identificador
   * nunca viaja crudo al dataLayer, en ninguna profundidad.
   */
  function cleanSync(value, key, depth, seen) {
    depth = depth || 0;
    if (depth >= 10) {
      log('maxDepth alcanzado, valor descartado en key:' + (key || 'raíz'));
      return null;
    }
    if (value === null || value === undefined || value === '') return null;
    var type = getType(value);
    if (type === 'number' && value === 0) return null;
    if (type === 'function' || type === 'symbol') return null;
    if (type === 'array' && value.length === 0) return null;
    if (type === 'object') {
      var hasKeys = false;
      for (var probe in value) {
        hasKeys = true;
        break;
      }
      if (!hasKeys) return null;
    }
    var lowerKey = key ? key.toLowerCase() : '';
    // `toSnakeCase` no separa camelCase: `userId` llega como `userid`, así que
    // se compara sin guiones bajos para que ninguna variante viaje sin hashear.
    if (isUserIdKey(lowerKey)) return hashUserId(value);
    if (ID_FIELDS[lowerKey] || lowerKey.indexOf('id') !== -1) {
      return type === 'string' ? normalizeVal(value, key) : keepAsIs(value, depth, seen);
    }
    // El código de moneda es el dato: `smartParse` lo quitaría como si acompañara a un precio.
    var parsed = CURRENCY_FIELDS[lowerKey] ? value : smartParse(value);
    // `smartParse` devuelve '' sólo cuando el valor era la moneda y nada más
    // ("USD"): no hay número que extraer, así que el campo se descarta en vez
    // de mandar "usd" suelto al dataLayer.
    if (parsed === '') return null;
    if (getType(parsed) === 'number') return parsed;
    if (type === 'object' || type === 'array') {
      if (seen.indexOf(value) !== -1) return null;
      seen.push(value);
    }
    if (type === 'array') {
      var cleanedArr = [];
      for (var i = 0; i < value.length; i++) {
        var item = cleanSync(value[i], null, depth + 1, seen);
        if (item !== null && item !== undefined) cleanedArr.push(item);
      }
      // `seen` es solo la rama actual: corta un ciclo, no un objeto repetido.
      seen.pop();
      return cleanedArr.length > 0 ? cleanedArr : null;
    }
    if (type === 'object') {
      var cleanedObj = {};
      var any = false;
      for (var objKey in value) {
        if (!Object.prototype.hasOwnProperty.call(value, objKey)) continue;
        var snakeKey = toSnakeCase(objKey);
        var cleanedVal = cleanSync(value[objKey], snakeKey, depth + 1, seen);
        if (cleanedVal !== null && cleanedVal !== undefined) {
          cleanedObj[snakeKey] = cleanedVal;
          any = true;
        } else {
          log('Campo descartado por clean:' + snakeKey);
        }
      }
      seen.pop();
      return any ? cleanedObj : null;
    }
    return type === 'string' ? normalizeVal(value, key) : value;
  }

  function isUserIdKey(snakeKey) {
    return snakeKey.split('_').join('') === 'userid';
  }

  /**
   * Un id numérico se hashea igual que uno de texto; un objeto, lista o booleano no es un identificador
   * válido y se descarta antes que enviarlo crudo. Se normaliza (minúsculas, sin espacios) porque Google
   * Ads y Meta calculan así su hash: con otro texto, el hash sería válido pero no coincidiría.
   */
  function hashUserId(value) {
    var type = getType(value);
    if (type !== 'string' && type !== 'number') return null;
    var normalized = String(value).trim().toLowerCase();
    return normalized === '' ? null : sha256Hex(normalized);
  }

  /** Lo que va bajo una clave de id se envía como llega, salvo un `user_id` que tenga dentro. */
  function keepAsIs(value, depth, seen) {
    var type = getType(value);
    if ((type !== 'object' && type !== 'array') || typeof value.toJSON === 'function') return value;
    if (depth >= 10 || seen.indexOf(value) !== -1) return null;
    seen.push(value);
    var out = type === 'array' ? [] : {};
    for (var key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      out[key] = isUserIdKey(toSnakeCase(key)) ? hashUserId(value[key]) : keepAsIs(value[key], depth + 1, seen);
    }
    seen.pop();
    return out;
  }

  function buildDedupKey(eventKey, name, payload) {
    return eventKey + '|' + name + '|' + (JSON.stringify(payload) || '');
  }

  function pushToDataLayer(obj) {
    global.dataLayer = global.dataLayer || [];
    global.dataLayer.push(obj);
  }

  /**
   * Orquesta un evento: valida el nombre, limpia cada campo de `dataObj`
   * (nunca lo que no pasó `cleanSync`), aborta si el payload serializado
   * supera 50KB, deduplica eventos idénticos dentro de una ventana de 2s,
   * y hace el patrón de reset (pushea null) antes del push real — así una
   * variable de GTM que lee un path anidado nunca arrastra un valor del
   * evento anterior.
   */
  function dispatch(eventKey, name, dataObj, usePascal) {
    if (!eventKey || !name || typeof name !== 'string' || !name.trim()) {
      log('dispatch abortado: nombre de evento inválido', { ev: eventKey, name: name });
      return;
    }

    var out = { event: eventKey };
    out.event_name = usePascal ? toPascalCase(name) : toSnakeCase(name);

    for (var key in dataObj) {
      if (!Object.prototype.hasOwnProperty.call(dataObj, key)) continue;
      if (!dataObj[key]) continue;
      var cleaned = cleanSync(dataObj[key], key, 0, []);
      if (cleaned !== null && cleaned !== undefined) out[key] = cleaned;
    }

    var serialized = JSON.stringify(out);
    var size = serialized ? serialized.length : 0;
    if (size > 50000) {
      log('Payload excede 50000 bytes(' + size + ' bytes), evento abortado:' + name);
      return;
    }

    var dedupKey = buildDedupKey(eventKey, name, out);
    var now = Date.now();
    if (dedupCache[dedupKey] && now - dedupCache[dedupKey] < 2000) {
      log('Evento duplicado ignorado:' + name);
      return;
    }
    dedupCache[dedupKey] = now;
    // Poda periódica: sin esto el caché crece sin límite en sesiones largas
    // (una entrada por combinación evento+payload distinta).
    if (++dedupPruneTicks >= 200) {
      dedupPruneTicks = 0;
      for (var cached in dedupCache) {
        if (Object.prototype.hasOwnProperty.call(dedupCache, cached) && now - dedupCache[cached] > 2000) {
          delete dedupCache[cached];
        }
      }
    }

    var reset = eventKey === 'ecommerce.track' ? { event_data: null, ecommerce: null } : { event_data: null };
    pushToDataLayer(reset);
    pushToDataLayer(out);
    log(eventKey, out);
  }

  global.tracker = {
    /** Convierte un dato en un código irreversible, para no enviar algo que identifique a una persona. */
    hash: function (text) {
      return sha256Hex(String(text));
    },
    /** Evento general: dataLayer.push({ event: 'custom.track', event_name, event_data }). */
    track: function (name, eventData) {
      dispatch('custom.track', name, { event_data: eventData }, false);
    },
    /** Evento ecommerce: dataLayer.push({ event: 'ecommerce.track', event_name, event_data, ecommerce }). */
    ecommerce: function (name, eventData, ecommerceData) {
      dispatch('ecommerce.track', name, { event_data: eventData, ecommerce: ecommerceData }, false);
    },
    /**
     * Acá `registerEvent` no registra nada todavía: delega en el engine si ya
     * arrancó y, si no existe, encola igual que el snippet de `<head>`. Existe
     * para que una referencia guardada por el sitio (`var t = window.tracker`,
     * capturada ANTES del arranque) siga funcionando después: el global pasa a
     * apuntar al engine, así que sin esto `t.registerEvent` era un
     * `TypeError`, y una llamada encolada quedaba en un array que ya nadie leía.
     */
    registerEvent: function (config) {
      var engineRef = global.__trackingSdkEngineRef;
      if (engineRef) {
        engineRef.registerEvent(config);
        return;
      }
      global.trackerQueue = global.trackerQueue || [];
      global.trackerQueue.push(['register', config]);
    },
  };

  pushToDataLayer({ event: 'tracker.ready' });
  log('activado', null);
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this);

// ─── 2. ENGINE — registro declarativo de eventos, detección, despacho ──────
(function (global) {
  'use strict';

  // Se guarda antes de interceptar la red: el pedido de novedades no puede contar como uno del sitio.
  var nativeFetch = typeof global.fetch === 'function' ? global.fetch : null;
  var NEWS_URL = 'https://cdn.jsdelivr.net/gh/williamslml/gtm-tracking-agent@main/sdk/changelog.json';
  var NEWS_GUIDE = 'https://github.com/williamslml/gtm-tracking-agent/blob/main/sdk/README.md#actualizar';
  var NEWS_DELAY_MS = 2000;

  if (global.__trackingSdkEngine) return;
  global.__trackingSdkEngine = true;

  var DEDUP_TTL_MS = 500; // Ventana de deduplicación de clicks (ms)
  var NETWORK_HISTORY_MAX = 10; // Máximo de peticiones HTTP en historial
  var STORAGE_POLL_MS = 500; // Intervalo de polling para cookies (ms)
  var SEQUENCE_TIMEOUT_MS = 300000; // Timeout para secuencias multi-trigger (5 min)
  var VISIBILITY_THRESHOLD = 0.1; // Umbral de IntersectionObserver (10%)
  var EARLY_MAX_AGE_MS = 30000; // Un clic anterior al arranque se repite solo si es reciente
  var FLOW_MAX_RUNS = 10; // Recorridos abiertos por flujo
  var FLOW_EXPIRES_MS = 3600000; // Cuánto vale un recorrido si el flujo no lo dice
  var FLOW_SWEEP_MS = 30000; // Cada cuánto se revisan los recorridos vencidos
  var MEMORY_MAX = 50; // Datos recordados por alcance
  var VALUE_MAX = 500; // Largo máximo de un dato recordado
  var TRACE_MAX = 100; // Decisiones que se guardan para explicar qué pasó

  // El reloj se puede adelantar en una prueba para no esperar un vencimiento real.
  function now() {
    return Date.now() + (Number(global.__trackerClockOffset) || 0);
  }
  function isEmpty(value) {
    return value === '' || value === null || value === undefined;
  }
  var OWN_KEY_PREFIX = 'tracker_'; // Lo que guarda el propio SDK no cuenta como cambio del sitio

  // Al repetir un clic anterior al arranque, la página puede ser otra: vale la ruta en la que ocurrió.
  var replayPath = null;
  function currentPath() {
    return replayPath !== null ? replayPath : global.location.pathname;
  }

  var DELEGATABLE_TRIGGERS = [
    'click',
    'change',
    'submit',
    'pointerdown',
    'form-submit',
    'focusin',
    'focusout',
    'input',
    'keydown',
    'mouseover',
    'copy',
    'paste',
  ];
  var NETWORK_TRIGGERS = ['http-request', 'xhr', 'fetch'];
  // Señales que el motor vigila por su cuenta: no son eventos del DOM y no se enlazan a un elemento.
  var SELF_OBSERVED_TRIGGERS = [
    'page-view',
    'history-change',
    'postmessage',
    'storage-change',
    'element-removed',
    'attribute-change',
    'text-change',
    'scroll-depth',
    'visible-time',
    'page-leave',
    'timer',
  ];
  var USES_NETWORK = /"(http-request|xhr|fetch|httpResponseData|httpRequestPayload)"/;

  /**
   * El navegador puede cargar una página por adelantado sin que nadie la vea. Lo que se cumple solo
   * (vistas, tiempos, elementos a la vista) espera a que la persona de verdad la abra.
   */
  function whenActivated(work) {
    if (document.prerendering)
      document.addEventListener(
        'prerenderingchange',
        function () {
          work();
        },
        { once: true }
      );
    else work();
  }

  function includes(arr, value) {
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] === value) return true;
    }
    return false;
  }

  /**
   * Acceso defensivo al storage del sitio. Con privacidad estricta (Brave,
   * Safari en incógnito) o la cuota llena, tanto resolver `global.localStorage`
   * como usarlo puede tirar `SecurityError` / `QuotaExceededError`. Nada de eso
   * puede romper el tracking: si el storage no está disponible, el evento se
   * procesa igual y solo se degrada lo que dependía de persistir (dedup en
   * memoria, valores vacíos al extraer parámetros).
   */
  function resolveStorage(type) {
    try {
      return type === 'localStorage' ? global.localStorage : global.sessionStorage;
    } catch (e) {
      return null;
    }
  }

  function storageGet(type, key) {
    var storage = resolveStorage(type);
    if (!storage) return null;
    try {
      return storage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function storageSet(type, key, value) {
    var storage = resolveStorage(type);
    if (!storage) return false;
    try {
      storage.setItem(key, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  function storageRemove(type, key) {
    var storage = resolveStorage(type);
    if (!storage) return;
    try {
      storage.removeItem(key);
    } catch (e) {}
  }

  /** Escritura de cookie defensiva: en un iframe sandboxeado `document.cookie` puede tirar. */
  function setCookie(value) {
    try {
      document.cookie = value;
    } catch (e) {}
  }

  /** Lectura de cookie defensiva (mismo motivo que `setCookie`). */
  function getCookieString() {
    try {
      return document.cookie || '';
    } catch (e) {
      return '';
    }
  }

  /**
   * Procesa la cola que dejó el snippet de `<head>` (ver sdk/README.md) si la
   * página llamó a `window.tracker.*` antes de que este script terminara de
   * cargar. El snippet define un `window.tracker` provisorio que solo encola
   * (`['register', cfg]` / `['track', name, data]` / `['ecommerce', ...]`);
   * acá se replica cada llamada sobre el engine ya en pie. Sin snippet esto es
   * un no-op: la página que solo usa el tag de GTM no cambia en nada.
   *
   * Se llama desde `setup()` DESPUÉS de `engine.init()` y de asignar
   * `global.tracker = engine` — con `engine` ya definido y el global ya
   * resuelto al engine (usar `global.tracker.track` acá sería un TypeError:
   * después de arrancar, `global.tracker` ES el engine, que no expone
   * `track`/`ecommerce`; esos viven en el despacho, `engine._dispatcher`).
   *
   * Alcance honesto: esto recupera las LLAMADAS encoladas y, si el tag de
   * instalación los anotó (`['early', tipo, elemento, ruta, hora]`), los clics
   * y envíos de formulario ocurridos entre la carga de GTM y la del SDK. Lo
   * anterior a GTM no lo observaba nadie, y un `registerEvent` encolado con
   * trigger de red no tiene el historial de requests anteriores al arranque
   * (mismo límite que ya existe para el interceptor).
   */
  /** Aplica un item de la cola (`['register', cfg]`, `['track', …]`, `['ecommerce', …]`, `['early', …]`) sobre el engine ya en pie. */
  function applyTrackerQueueItem(engine, item) {
    if (!item || !item.length) return;
    var kind = item[0];
    try {
      if (kind === 'register') {
        engine.registerEvent(item[1]);
      } else if (kind === 'track') {
        engine._dispatcher.track(item[1], item[2]);
      } else if (kind === 'ecommerce') {
        engine._dispatcher.ecommerce(item[1], item[2], item[3]);
      } else if (kind === 'early') {
        engine._early.push({ type: item[1], target: item[2], path: item[3], time: item[4], done: {} });
      }
    } catch (e) {
      // Un item mal formado nunca debe tumbar el resto de la cola ni el
      // arranque del SDK.
    }
  }

  function processTrackerQueue(engine) {
    // Si la página nunca definió la cola (no usó el snippet ni llamó a
    // `window.tracker.*` antes del arranque), no hay nada que hacer.
    var queue = global.trackerQueue;
    if (!queue) return;

    engine._holdInitial();
    for (var i = 0; i < queue.length; i++) {
      applyTrackerQueueItem(engine, queue[i]);
    }
    // Después de registrar todo lo encolado: un clic se repite contra los eventos que ya existen,
    // y recién entonces se cuenta la vista de la página en la que quedó la persona.
    engine._replayEarly();
    engine._releaseInitial();

    // La cola no queda como un array muerto: si una referencia vieja al
    // `window.tracker` provisorio del snippet sigue encolando DESPUÉS del
    // arranque, su `push` aplica la llamada al engine en vez de perderla en un
    // array que ya nadie lee.
    global.trackerQueue = {
      push: function (item) {
        applyTrackerQueueItem(engine, item);
      },
    };
  }

  function setup() {
    var engine = {
      // ─── Estado interno ───────────────────────────────────────────────
      // Capturado ACÁ, antes de pisar global.tracker más abajo — sigue
      // siendo el objeto de despacho (track/ecommerce), nunca el engine.
      _dispatcher: global.tracker,
      _events: {},
      _observer: null,
      _networkIntercepted: false,
      _debug: global.__trackerDebug || false,
      _multiTriggerState: {},
      _lastPostMessageData: null,
      _lastHTTPData: null,
      _networkHistory: [],
      _dedupMap: {},
      _dedupPruneTicks: 0,
      _early: [],
      _listening: {},
      _recentClicks: {},
      _watchingRoutes: false,
      _heldInitial: null,
      _observerPending: false,
      _lastStorageChange: null,
      _flows: {},
      _flowTimer: null,
      _activeRun: null,
      _pageMemory: {},
      _frequency: {},
      _trace: [],
      _storageChangeIntervals: {},
      _storageSetItemPatched: {},
      _historyCallbacks: {},

      // ═══════════════════════════════════════════════════════════════
      // NORMALIZACIÓN Y EXTRACCIÓN CENTRALIZADAS (métodos propios, sin
      // depender de ninguna librería de utilidades compartida)
      // ═══════════════════════════════════════════════════════════════

      /** Normaliza texto para comparación: lowercase, sin diacríticos, espacios colapsados. */
      _normalize: function (str) {
        if (!str) return '';
        return str
          .toLowerCase()
          .replace(/[áàäâã]/g, 'a')
          .replace(/[éèëê]/g, 'e')
          .replace(/[íìïî]/g, 'i')
          .replace(/[óòöôõ]/g, 'o')
          .replace(/[úùüû]/g, 'u')
          .replace(/ñ/g, 'n')
          .replace(/ç/g, 'c')
          .replace(/[​‌‍﻿ ]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      },

      /** Extrae href del elemento o del <a> más cercano. */
      _getHref: function (el) {
        if (!el) return '';
        return (
          (el.getAttribute && el.getAttribute('href')) ||
          (el.closest && el.closest('a') ? el.closest('a').getAttribute('href') : '') ||
          ''
        );
      },

      /**
       * Extrae un valor anidado de un objeto/JSON-string usando un path de puntos (soporta 'items[0].price').
       * Con `strict`, un texto que no es JSON da vacío: el cuerpo de un pedido o un mensaje puede traer
       * datos que nadie pidió, como una contraseña.
       */
      _extractPathFromValue: function (rawValue, path, strict) {
        if (!path) return rawValue;
        try {
          var data = rawValue;
          if (typeof rawValue === 'string') {
            try {
              data = JSON.parse(rawValue);
            } catch (e) {
              return strict ? '' : rawValue;
            }
          }
          if (!data) return '';

          var parts = path.replace(/\[/g, '.').replace(/\]/g, '').split('.');
          var cleanParts = [];
          for (var i = 0; i < parts.length; i++) {
            if (parts[i]) cleanParts.push(parts[i]);
          }

          var result = data;
          for (var j = 0; j < cleanParts.length; j++) {
            if (result === null || result === undefined) return '';
            var part = cleanParts[j];
            result = /^\d+$/.test(part) ? result[parseInt(part, 10)] : result[part];
          }

          if (result === null || result === undefined) return '';
          return typeof result === 'object' ? JSON.stringify(result) : String(result);
        } catch (e) {
          return strict ? '' : rawValue;
        }
      },

      /** El cuerpo de un pedido: JSON, o un formulario (`clave=valor`) que se lee por el nombre del campo. */
      _readPayload: function (payload, path) {
        var value = this._extractPathFromValue(payload, path, true);
        if (value === '' && path && typeof payload === 'string' && !/^\s*[[{<]/.test(payload))
          value = new URLSearchParams(payload).get(path) || '';
        return value;
      },

      /** Query param(s) de una URL completa. Sin `param`, devuelve TODOS como JSON string. */
      _getQueryParam: function (url, param) {
        try {
          var urlObj = new URL(url, global.location.origin);
          if (param) return urlObj.searchParams.get(param) || '';
          var params = {};
          urlObj.searchParams.forEach(function (val, key) {
            params[key] = val;
          });
          return JSON.stringify(params);
        } catch (e) {
          return '';
        }
      },

      _getHTTPData: function (filter) {
        if (!filter) return this._lastHTTPData;
        for (var i = 0; i < this._networkHistory.length; i++) {
          if (this._networkHistory[i].url.indexOf(filter) !== -1) return this._networkHistory[i];
        }
        return this._lastHTTPData;
      },

      // ═══════════════════════════════════════════════════════════════
      // INICIALIZACIÓN
      // ═══════════════════════════════════════════════════════════════

      init: function () {
        // Nada se prepara por adelantado. Interceptar la red, vigilar el DOM y escuchar cada tipo de
        // interacción cuestan en cada página aunque ningún evento los use: se activan al registrar el
        // primer evento que los necesita.
      },

      /** Activa solo lo que este evento necesita. */
      _prepareFor: function (config) {
        var text;
        try {
          text = JSON.stringify(config);
        } catch (err) {
          text = null;
        }
        if (text === null || USES_NETWORK.test(text)) this._setupNetworkInterception();
      },

      _ensureObserver: function () {
        if (this._observer || this._observerPending) return;
        var self = this;
        if (document.body) {
          this._setupMutationObserver();
          return;
        }
        this._observerPending = true;
        document.addEventListener('DOMContentLoaded', function () {
          self._observerPending = false;
          self._setupMutationObserver();
        });
      },

      /**
       * Las señales que se cumplen solas al registrar (la vista de la página actual) esperan a que
       * se repitan los clics anteriores al arranque. Sin esto, un recorrido que empieza con un clic
       * temprano y sigue con la página a la que ese clic llevó veía los pasos al revés.
       */
      _fireInitial: function (fire) {
        if (this._heldInitial) this._heldInitial.push(fire);
        else fire();
      },

      _holdInitial: function () {
        if (this._heldInitial) return false;
        this._heldInitial = [];
        return true;
      },

      _releaseInitial: function () {
        var held = this._heldInitial || [];
        this._heldInitial = null;
        for (var i = 0; i < held.length; i++) {
          try {
            held[i]();
          } catch (err) {
            // Una vista que falla no frena a las demás.
          }
        }
      },

      // ═══════════════════════════════════════════════════════════════
      // REGISTRO DE EVENTOS
      // ═══════════════════════════════════════════════════════════════

      registerEvent: function (config) {
        if (!config || !config.id) return;

        var isMultiTrigger = config.multiTriggerMode && config.multiTriggerMode !== 'single';
        this._prepareFor(config);
        var holding = this._holdInitial();

        try {
          if (isMultiTrigger && config.triggers && config.triggers.length > 0) {
            this._ensureObserver();
            this._registerMultiTrigger(config);
          } else {
            if (config.steps && config.steps.length > 0) this._registerFlow(config);
            else this._registerSingleTrigger(config);
            // Un evento que se registra después del arranque también recibe los clics tempranos.
            if (this._early.length > 0) this._replayEarly(config);
          }
        } catch (err) {
          // Un evento mal configurado no corta el script que lo registra.
          this._note(config.id, 'invalid', String((err && err.message) || err));
        } finally {
          if (holding) this._releaseInitial();
        }
      },

      _registerSingleTrigger: function (config) {
        if (!config.trigger) return;
        var self = this;
        this._events[config.id] = config;

        if (includes(DELEGATABLE_TRIGGERS, config.trigger)) {
          this._listenFor(config.trigger === 'form-submit' ? 'submit' : config.trigger);
        } else if (
          config.selector &&
          !includes(NETWORK_TRIGGERS, config.trigger) &&
          (config.trigger === 'element-visible' || !includes(SELF_OBSERVED_TRIGGERS, config.trigger))
        ) {
          this._ensureObserver();
        }

        if (!includes(DELEGATABLE_TRIGGERS, config.trigger) && !includes(NETWORK_TRIGGERS, config.trigger)) {
          if (config.trigger === 'element-visible') {
            whenActivated(function () {
              self._setupElementVisibility(config);
            });
          } else if (config.trigger === 'page-view' || config.trigger === 'history-change') {
            this._setupPageView(config);
          } else if (config.trigger === 'postmessage') {
            this._setupPostMessage(config);
          } else if (config.trigger === 'storage-change') {
            this._setupStorageChange(config);
          } else if (
            config.trigger === 'element-removed' ||
            config.trigger === 'attribute-change' ||
            config.trigger === 'text-change'
          ) {
            this._setupDomChange(config);
          } else if (config.trigger === 'scroll-depth') {
            this._setupScrollDepth(config);
          } else if (config.trigger === 'visible-time') {
            this._setupVisibleTime(config);
          } else if (config.trigger === 'page-leave') {
            this._setupPageLeave(config);
          } else if (config.trigger === 'timer') {
            whenActivated(function () {
              self._setupTimer(config);
            });
          }
        }
      },

      // ─── Señales que no son una interacción ───────────────────────────

      /**
       * `element-removed`: algo que coincide con el selector sale de la página.
       * `attribute-change`: cambia `attributeChangeConfig.attribute` (y, si se indica, queda en `value`).
       * `text-change`: cambia el texto del elemento.
       */
      _setupDomChange: function (config) {
        if (!config.selector || typeof MutationObserver === 'undefined') return;
        var self = this;
        var kind = config.trigger;
        var ac = config.attributeChangeConfig || {};
        var lastText = [];
        var matching = function (node) {
          if (!node || node.nodeType !== 1) return null;
          try {
            if (node.matches(config.selector)) return node;
            return kind === 'element-removed' ? node.querySelector(config.selector) : node.closest(config.selector);
          } catch (err) {
            return null;
          }
        };
        var start = function () {
          new MutationObserver(function (mutations) {
            for (var i = 0; i < mutations.length; i++) {
              var mutation = mutations[i];
              if (kind === 'element-removed') {
                for (var j = 0; j < mutation.removedNodes.length; j++) {
                  var gone = matching(mutation.removedNodes[j]);
                  if (gone) self._handleEvent(config, {}, gone);
                }
              } else if (kind === 'attribute-change') {
                var changed = mutation.type === 'attributes' ? matching(mutation.target) : null;
                if (changed !== mutation.target) continue;
                if (ac.value !== undefined && changed.getAttribute(ac.attribute) !== String(ac.value)) continue;
                self._handleEvent(config, {}, changed);
              } else {
                var owner = matching(mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement);
                if (!owner) continue;
                var text = owner.textContent || '';
                var known = -1;
                for (var k = 0; k < lastText.length; k++) {
                  if (lastText[k].el === owner) known = k;
                }
                if (known >= 0 && lastText[known].text === text) continue;
                if (known >= 0) lastText[known].text = text;
                else if (lastText.length < 50) lastText.push({ el: owner, text: text });
                self._handleEvent(config, {}, owner);
              }
            }
          }).observe(
            document.documentElement,
            kind === 'attribute-change'
              ? { attributes: true, subtree: true, attributeFilter: ac.attribute ? [ac.attribute] : undefined }
              : { childList: true, subtree: true, characterData: kind === 'text-change' }
          );
        };
        if (document.documentElement) start();
      },

      /** `scroll-depth`: una vez por página, al pasar `scrollConfig.percent` del alto. */
      _setupScrollDepth: function (config) {
        var self = this;
        var percent = Number(config.scrollConfig && config.scrollConfig.percent) || 50;
        var done = null;
        var check = function () {
          if (done === location.pathname) return;
          var doc = document.documentElement;
          var total = doc.scrollHeight - global.innerHeight;
          var reached = total <= 0 ? 100 : ((global.pageYOffset || doc.scrollTop) / total) * 100;
          if (reached < percent) return;
          done = location.pathname;
          self._handleEvent(config, {}, document.body);
        };
        global.addEventListener('scroll', check, { passive: true });
      },

      /** `visible-time`: el elemento estuvo a la vista `visibleConfig.ms` seguidos. Una vez por elemento. */
      _setupVisibleTime: function (config) {
        if (!config.selector) return;
        var self = this;
        var needed = Number(config.visibleConfig && config.visibleConfig.ms) || 1000;
        var seen = [];
        var STEP = 250;
        setInterval(function () {
          if (document.visibilityState === 'hidden') return;
          var elements;
          try {
            elements = document.querySelectorAll(config.selector);
          } catch (err) {
            return;
          }
          for (var i = 0; i < elements.length && i < 20; i++) {
            var el = elements[i];
            var entry = null;
            for (var j = 0; j < seen.length; j++) {
              if (seen[j].el === el) entry = seen[j];
            }
            if (!entry) {
              if (seen.length >= 50) continue;
              entry = { el: el, ms: 0, done: false };
              seen.push(entry);
            }
            if (entry.done) continue;
            var rect = el.getBoundingClientRect();
            var inView =
              rect.width > 0 &&
              rect.height > 0 &&
              rect.bottom > 0 &&
              rect.top < global.innerHeight &&
              rect.right > 0 &&
              rect.left < global.innerWidth;
            entry.ms = inView ? entry.ms + STEP : 0;
            if (entry.ms < needed) continue;
            entry.done = true;
            self._handleEvent(config, {}, el);
          }
        }, STEP);
      },

      /** `page-leave`: la persona se va o esconde la pestaña. Una vez por página. */
      _setupPageLeave: function (config) {
        var self = this;
        var done = null;
        var leave = function () {
          if (done === location.pathname) return;
          done = location.pathname;
          self._handleEvent(config, {}, document.body);
        };
        global.addEventListener('pagehide', leave);
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'hidden') leave();
        });
      },

      /** `timer`: pasó `timerConfig.ms` en la página. */
      _setupTimer: function (config) {
        var self = this;
        setTimeout(
          function () {
            self._handleEvent(config, {}, document.body);
          },
          Math.max(0, Number(config.timerConfig && config.timerConfig.ms) || 0)
        );
      },

      // ═══════════════════════════════════════════════════════════════
      // MULTI-TRIGGER (OR / AND / Sequence)
      // ═══════════════════════════════════════════════════════════════

      _registerMultiTrigger: function (config) {
        var multiTriggerMode = config.multiTriggerMode;
        var triggers = config.triggers;
        var sequenceConfig = config.sequenceConfig;
        var self = this;

        this._multiTriggerState[config.id] = {
          mode: multiTriggerMode,
          triggered: false,
          completedTriggers: [],
          lastTriggerTime: Date.now(),
          sequenceStep: 0,
        };

        for (var index = 0; index < triggers.length; index++) {
          (function (triggerConfig, idx) {
            if (!triggerConfig || !triggerConfig.trigger) return;
            var wrappedConfig = {};
            for (var k in config) {
              if (Object.prototype.hasOwnProperty.call(config, k)) wrappedConfig[k] = config[k];
            }
            wrappedConfig.trigger = triggerConfig.trigger;
            wrappedConfig.selector = triggerConfig.selector || config.selector;
            wrappedConfig.selectorText = triggerConfig.selectorText || undefined;
            wrappedConfig.xhrConfig = triggerConfig.xhrConfig || config.xhrConfig;
            wrappedConfig.postMessageConfig = triggerConfig.postMessageConfig || config.postMessageConfig;
            wrappedConfig.storageChangeConfig = triggerConfig.storageChangeConfig || config.storageChangeConfig;
            wrappedConfig.attributeChangeConfig = triggerConfig.attributeChangeConfig || config.attributeChangeConfig;
            wrappedConfig.scrollConfig = triggerConfig.scrollConfig || config.scrollConfig;
            wrappedConfig.visibleConfig = triggerConfig.visibleConfig || config.visibleConfig;
            wrappedConfig.timerConfig = triggerConfig.timerConfig || config.timerConfig;
            wrappedConfig.keyConfig = triggerConfig.keyConfig || config.keyConfig;
            wrappedConfig._multiTriggerIndex = idx;
            wrappedConfig._multiTriggerMode = multiTriggerMode;
            wrappedConfig._triggerCount = triggers.length;
            wrappedConfig._sequenceConfig = sequenceConfig;
            wrappedConfig._isMultiTrigger = true;
            wrappedConfig._currentTriggerId = triggerConfig.id;

            self._events[config.id + '_' + idx] = wrappedConfig;
            self._setupMultiTriggerListener(wrappedConfig, multiTriggerMode, sequenceConfig);
          })(triggers[index], index);
        }
      },

      _setupMultiTriggerListener: function (config, mode, sequenceConfig) {
        var trigger = config.trigger;

        if (includes(DELEGATABLE_TRIGGERS, trigger)) {
          this._setupDelegatedMultiTrigger(config, mode);
        } else if (trigger === 'element-visible') {
          this._setupElementVisibilityMultiTrigger(config, mode);
        } else if (trigger === 'page-view' || trigger === 'history-change') {
          this._setupPageViewMultiTrigger(config, mode, sequenceConfig);
        } else if (trigger === 'postmessage') {
          this._setupPostMessageMultiTrigger(config, mode);
        } else if (trigger === 'storage-change') {
          this._setupStorageChangeMultiTrigger(config, mode);
        } else {
          this._setupSignalMultiTrigger(config, mode);
        }
      },

      /** Las demás señales usan el mismo vigilante que un evento de un solo trigger, y avisan a la combinación. */
      _setupSignalMultiTrigger: function (config, mode) {
        var self = this;
        var signal = {
          id: config.id + '_' + config._multiTriggerIndex,
          trigger: config.trigger,
          selector: config.selector,
          filters: config.filters,
          attributeChangeConfig: config.attributeChangeConfig,
          scrollConfig: config.scrollConfig,
          visibleConfig: config.visibleConfig,
          timerConfig: config.timerConfig,
        };
        signal._notify = function (event, element) {
          var state = self._multiTriggerState[config.id];
          if (state && !state.triggered)
            self._handleMultiTriggerLogic(config, config.id, state, config._multiTriggerIndex, mode, event, element);
        };
        if (config.trigger === 'scroll-depth') this._setupScrollDepth(signal);
        else if (config.trigger === 'visible-time') this._setupVisibleTime(signal);
        else if (config.trigger === 'page-leave') this._setupPageLeave(signal);
        else if (config.trigger === 'timer') this._setupTimer(signal);
        else if (
          config.trigger === 'element-removed' ||
          config.trigger === 'attribute-change' ||
          config.trigger === 'text-change'
        )
          this._setupDomChange(signal);
      },

      /**
       * Listener delegado para multi-triggers. A diferencia de la
       * plataforma de referencia (que siempre escucha 'click' salvo
       * form-submit, un bug real no documentado ahí), acá se respeta
       * `config.trigger` de verdad — decisión explícita, ver conversación:
       * no tiene sentido reproducir un bug ajeno a propósito.
       */
      _setupDelegatedMultiTrigger: function (config, mode) {
        var self = this;
        var eventType = config.trigger === 'form-submit' ? 'submit' : config.trigger;
        document.addEventListener(
          eventType,
          function (e) {
            var target = e.target;
            if (!target) return;

            var parentConfigId = config.id;
            var state = self._multiTriggerState[parentConfigId];
            if (!state || state.triggered) return;

            if (eventType === 'keydown' && config.keyConfig && config.keyConfig.key && e.key !== config.keyConfig.key)
              return;
            var triggerIndex = config._multiTriggerIndex;

            if (config.selector) {
              var candidates = self._gatherCandidates(target, config.selector).filter(function (el) {
                return self._matchesSignals(el, config);
              });
              var matchedEl = self._resolveTarget(candidates, config);
              if (!matchedEl) return;
              if (self._isRecentDuplicate(config, matchedEl)) return;

              self._handleMultiTriggerLogic(config, parentConfigId, state, triggerIndex, mode, e, matchedEl);
            }
          },
          true // Captura: ver _listenFor.
        );
      },

      _setupElementVisibilityMultiTrigger: function (config, mode) {
        if (!config.selector) return;
        // Navegadores sin IntersectionObserver: el evento no se detecta, pero
        // el registro no lanza un error en la página del sitio.
        if (typeof IntersectionObserver === 'undefined') {
          if (this._debug)
            console.warn('[Tracker]', config.id, 'IntersectionObserver no disponible: element-visible omitido');
          return;
        }
        var self = this;
        var parentConfigId = config.id;

        config._visibilityObserver = new IntersectionObserver(
          function (entries) {
            var state = self._multiTriggerState[parentConfigId];
            if (!state || state.triggered) return;

            for (var i = 0; i < entries.length; i++) {
              if (!entries[i].isIntersecting) continue;
              var triggerIndex = config._multiTriggerIndex;
              self._handleMultiTriggerLogic(config, parentConfigId, state, triggerIndex, mode, {}, entries[i].target);
            }
          },
          { threshold: VISIBILITY_THRESHOLD }
        );
        config._observedElements = [];

        this._observeVisibilityTargets(config);
      },

      _setupPageViewMultiTrigger: function (config, mode, sequenceConfig) {
        var self = this;
        var parentConfigId = config.id;
        var isSPA = config.filters && config.filters.pageFilter && config.filters.pageFilter.spa;

        var initialFired = false;

        var handlePageView = function () {
          var state = self._multiTriggerState[parentConfigId];
          if (!state || state.triggered) return;

          if (config.filters && config.filters.pageFilter && config.filters.pageFilter.enabled) {
            if (!self._checkPageFilter(config.filters.pageFilter)) return;
          }

          var triggerIndex = config._multiTriggerIndex;
          self._handleMultiTriggerLogic(config, parentConfigId, state, triggerIndex, mode, {}, document.body);
        };

        // Mismo criterio que `_setupPageView`: la vista inicial se dispara una sola vez. Si ningún
        // dato depende de lo dibujado, sale apenas hay documento; si depende, con `load` o con el
        // rebote (`visibilitychange` -> hidden).
        var fireInitialOnce = function () {
          if (initialFired) return;
          initialFired = true;
          whenActivated(handlePageView);
        };

        if (
          document.readyState === 'complete' ||
          (document.readyState !== 'loading' && !self._needsRenderedDom(config.parameters))
        ) {
          self._fireInitial(fireInitialOnce);
        } else if (!self._needsRenderedDom(config.parameters)) {
          document.addEventListener('DOMContentLoaded', fireInitialOnce);
        } else {
          global.addEventListener('load', fireInitialOnce, { once: true });
          document.addEventListener('visibilitychange', function onHidden() {
            if (document.visibilityState === 'hidden') {
              fireInitialOnce();
              document.removeEventListener('visibilitychange', onHidden);
            }
          });
        }

        if (isSPA) {
          self._patchHistoryPushState(handlePageView, config.id + '_' + config._multiTriggerIndex);
        }
      },

      _setupPostMessageMultiTrigger: function (config, mode) {
        var self = this;
        var parentConfigId = config.id;
        global.addEventListener('message', function (e) {
          var state = self._multiTriggerState[parentConfigId];
          if (!state || state.triggered) return;
          var message = self._readMessage(config.postMessageConfig, e);
          if (!message) return;

          self._lastPostMessageData = message.data;
          var triggerIndex = config._multiTriggerIndex;
          self._handleMultiTriggerLogic(config, parentConfigId, state, triggerIndex, mode, e, document.body);
        });
      },

      _setupStorageChangeMultiTrigger: function (config, mode) {
        var sc = config.storageChangeConfig;
        if (!sc || !sc.storageType) return;
        var self = this;
        var parentConfigId = config.id;
        var storageType = sc.storageType;
        var key = sc.key;

        var fireTrigger = function (e) {
          var state = self._multiTriggerState[parentConfigId];
          if (!state || state.triggered) return;
          var triggerIndex = config._multiTriggerIndex;
          self._handleMultiTriggerLogic(config, parentConfigId, state, triggerIndex, mode, e, document.body);
        };

        if (storageType === 'cookie') {
          var lastValue = getCookieString();
          setInterval(function () {
            var current = getCookieString();
            if (current === lastValue) return;
            var prev = lastValue;
            lastValue = current;
            var readCookie = function (str, k) {
              var match = str.split('; ').filter(function (row) {
                return row.indexOf(k + '=') === 0;
              })[0];
              return match ? match.split('=')[1] : null;
            };
            if (!key || readCookie(prev, key) !== readCookie(current, key)) fireTrigger({});
          }, STORAGE_POLL_MS);
          return;
        }

        var storageObj = resolveStorage(storageType);
        global.addEventListener('storage', function (e) {
          if (e.storageArea !== storageObj) return;
          if (key && e.key !== key) return;
          if (!key && e.key && String(e.key).indexOf(OWN_KEY_PREFIX) === 0) return;
          if (!self._storageChangePasses(sc, e)) return;
          fireTrigger(e);
        });

        // El evento nativo 'storage' NUNCA dispara en la misma pestaña que
        // hizo el cambio (solo en otras pestañas/ventanas) — sin este
        // parche, un storage-change dentro de un multi-trigger nunca
        // detectaba el caso más común: el propio sitio escribiendo en su
        // storage. Mismo patrón que ya usa `_setupStorageChange` (single
        // trigger) más abajo — bug real: acá faltaba.
        // El parche se instala UNA sola vez por storage: con dos eventos
        // `storage-change` sobre el mismo storage, envolver `setItem` de nuevo
        // dejaba wraps anidados y una sola escritura disparaba N StorageEvent
        // sintéticos — cada listener los recibía todos y los eventos salían
        // duplicados (la dedup por `duplicateConfig` no siempre los absorbe).
        this._watchStorage(storageType);
      },

      /**
       * Con `path`, el cambio cuenta solo si cambió ese dato dentro del valor guardado. Con
       * `direction`, solo si es un número que subió (`increase`) o bajó (`decrease`). Deja
       * anotado el valor anterior y la diferencia para `storagePreviousValue` y `storageChangeDelta`.
       */
      _storageChangePasses: function (sc, e) {
        var before = this._extractPathFromValue(
          e.oldValue === null || e.oldValue === undefined ? '' : e.oldValue,
          sc.path
        );
        var after = this._extractPathFromValue(
          e.newValue === null || e.newValue === undefined ? '' : e.newValue,
          sc.path
        );
        var numbers = before !== '' && after !== '' && !isNaN(Number(before)) && !isNaN(Number(after));
        var delta = numbers ? Number(after) - Number(before) : '';
        if (sc.path && String(before) === String(after)) return false;
        if (sc.direction === 'increase' && !(numbers && delta > 0)) return false;
        if (sc.direction === 'decrease' && !(numbers && delta < 0)) return false;
        this._lastStorageChange = {
          previous: typeof before === 'object' ? '' : before,
          delta: delta === '' ? '' : Math.abs(Math.round(delta * 100) / 100),
        };
        return true;
      },

      _handleMultiTriggerLogic: function (config, parentConfigId, state, triggerIndex, mode, event, element) {
        if (mode === 'or') {
          this._handleEvent(config, event, element);
          this._markMultiTriggerComplete(parentConfigId, true);
        } else if (mode === 'and') {
          if (!includes(state.completedTriggers, triggerIndex)) {
            state.completedTriggers.push(triggerIndex);
            if (state.completedTriggers.length === config._triggerCount) {
              this._handleEvent(config, event, element);
              this._markMultiTriggerComplete(parentConfigId, true);
            }
          }
        } else if (mode === 'sequence') {
          if (triggerIndex === state.sequenceStep) {
            var now = Date.now();
            var timeout = (config._sequenceConfig && config._sequenceConfig.timeout) || SEQUENCE_TIMEOUT_MS;

            if (now - state.lastTriggerTime > timeout) {
              state.sequenceStep = 0;
              state.completedTriggers = [];
            }

            if (!includes(state.completedTriggers, triggerIndex)) {
              state.completedTriggers.push(triggerIndex);
              state.lastTriggerTime = now;
              state.sequenceStep++;

              if (state.completedTriggers.length === config._triggerCount) {
                this._handleEvent(config, event, element);
                this._markMultiTriggerComplete(parentConfigId, true);
              }
            }
          }
        }
      },

      _markMultiTriggerComplete: function (eventId, triggered) {
        if (this._multiTriggerState[eventId]) this._multiTriggerState[eventId].triggered = triggered;
      },

      // ═══════════════════════════════════════════════════════════════
      // RESOLUCIÓN DE SELECTORES (gate de señales → candidatos → scoring → dedup)
      // ═══════════════════════════════════════════════════════════════

      /** Gate de señales: valida texto/href del elemento. Sin señales definidas, pasa siempre. */
      _matchesSignals: function (el, config) {
        var hasText = !!config.selectorText;
        var hasHref = !!config.selectorHref;
        if (!hasText && !hasHref) return true;
        if (
          hasText &&
          this._normalize(el.textContent || el.innerText || '').indexOf(this._normalize(config.selectorText)) !== -1
        ) {
          return true;
        }
        if (hasHref && this._normalize(this._getHref(el)).indexOf(this._normalize(config.selectorHref)) !== -1) {
          return true;
        }
        return false;
      },

      /** Candidatos en la ruta del click que coinciden con el selector base. */
      _gatherCandidates: function (target, selector) {
        if (!selector || !target) return [];
        try {
          // Se sube desde el elemento en vez de buscar en toda la página: cuesta lo mismo con diez
          // nodos que con diez mil, y sirve para un clic temprano sobre algo que la página ya quitó.
          var found = [];
          for (var node = target; node && node.nodeType === 1; node = node.parentElement) {
            if (node.matches(selector)) found.unshift(node);
          }
          return found;
        } catch (err) {
          return [];
        }
      },

      /** Scoring (solo si 2+ candidatos pasan el gate). Prioridad: href > texto > estructura. */
      _scoreCandidate: function (el, config) {
        var score = 0;
        var href = this._getHref(el);

        if (config.selectorHref) {
          var nh = this._normalize(href);
          var nc = this._normalize(config.selectorHref);
          if (nh === nc) score += 40;
          else if (nh && nh.indexOf(nc) !== -1) score += 20;
        }

        if (config.selectorText) {
          var nt = this._normalize(el.textContent || '');
          var ns = this._normalize(config.selectorText);
          if (nt === ns) score += 30;
          else if (nt.indexOf(ns) !== -1) score += 20;
        }

        var depth = 0;
        var node = el;
        while (node.parentElement) {
          depth++;
          node = node.parentElement;
        }
        score += Math.max(0, 10 - Math.floor(depth / 3));

        return score;
      },

      /** Candidato único → direct_match; múltiples → scored_match/ambiguous_resolved; ninguno → null (fail-safe silencioso). */
      _resolveTarget: function (candidates, config) {
        var dbg = this._debug;
        if (!candidates || !candidates.length) {
          if (dbg) console.debug('[Tracker]', config.id, 'decision=ignored reason=no_candidates');
          return null;
        }
        if (candidates.length === 1) {
          if (dbg) console.debug('[Tracker]', config.id, 'decision=direct_match candidates=1');
          return candidates[0];
        }

        var self = this;
        var scored = [];
        for (var i = 0; i < candidates.length; i++) {
          scored.push({ el: candidates[i], score: self._scoreCandidate(candidates[i], config) });
        }
        scored.sort(function (a, b) {
          return b.score - a.score;
        });

        var topScore = scored[0].score;
        var tied = [];
        for (var j = 0; j < scored.length; j++) {
          if (scored[j].score === topScore) tied.push(scored[j]);
        }

        var winner;
        var reason;
        if (tied.length === 1) {
          winner = tied[0].el;
          reason = 'scored_match';
        } else {
          winner = tied[0].el;
          for (var k = 1; k < tied.length; k++) {
            var pos = winner.compareDocumentPosition(tied[k].el);
            if (pos & Node.DOCUMENT_POSITION_PRECEDING) winner = tied[k].el;
          }
          reason = 'ambiguous_resolved';
        }

        if (dbg)
          console.debug(
            '[Tracker]',
            config.id,
            'decision=' + reason,
            'candidates=' + candidates.length,
            'score=' + topScore,
            winner
          );
        return winner;
      },

      /**
       * Bloquea re-disparo dentro de DEDUP_TTL_MS con la misma combinación
       * evento+selector+texto+href. Incluye `config.id` a propósito — sin
       * esto, dos eventos DISTINTOS registrados sobre el mismo elemento se
       * pisaban entre sí (el segundo se descartaba como "duplicado" del
       * primero, aunque fueran configs completamente distintas) — bug real
       * encontrado probando el motor con dos eventos en el mismo botón.
       */
      _isRecentDuplicate: function (config, el) {
        var text = this._normalize(el.textContent || '').slice(0, 60);
        var href = this._normalize(this._getHref(el));
        var key = 'tracker_click\x00' + config.id + '\x00' + (config.selector || '') + '\x00' + text + '\x00' + href;
        var now = Date.now();

        // El mismo elemento, o uno igual que reemplazó al que el sitio acaba de redibujar. Dos campos o
        // dos botones «Agregar» distintos no son un repetido aunque tengan el mismo texto.
        var last = this._recentClicks[key];
        if (last && now - last.time < DEDUP_TTL_MS && (last.el === el || last.el.isConnected === false)) {
          if (this._debug) console.debug('[Tracker]', config.id, 'decision=ignored reason=duplicate_ttl');
          return true;
        }
        this._recentClicks[key] = { time: now, el: el };
        // Poda periódica (mismo motivo que en el despacho): las claves de
        // clicks son de alta rotación — una por click y elemento.
        if (++this._dedupPruneTicks >= 200) {
          this._dedupPruneTicks = 0;
          for (var cached in this._recentClicks) {
            if (!Object.prototype.hasOwnProperty.call(this._recentClicks, cached)) continue;
            if (now - this._recentClicks[cached].time > DEDUP_TTL_MS) {
              delete this._recentClicks[cached];
            }
          }
        }
        return false;
      },

      // ═══════════════════════════════════════════════════════════════
      // LISTENERS GLOBALES (delegación de eventos)
      // ═══════════════════════════════════════════════════════════════

      /**
       * Escucha un tipo de interacción, una sola vez y solo si algún evento lo usa. En fase de
       * captura, antes que el código del sitio: un enrutador cambia la ruta y redibuja al recibir el
       * clic, y un widget puede frenar la propagación. Después ya no se sabe en qué página ni sobre
       * qué ocurrió.
       */
      _listenFor: function (type) {
        if (this._listening[type]) return;
        this._listening[type] = true;
        var self = this;
        document.addEventListener(
          type,
          function (e) {
            if (e.target) self._dispatchInteraction(type, e.target, e);
          },
          true
        );
      },

      /** Busca qué eventos registrados corresponden a esta interacción y los dispara. `only` limita a uno. */
      _dispatchInteraction: function (type, target, e, only, done) {
        var self = this;
        for (var id in this._events) {
          if (!Object.prototype.hasOwnProperty.call(this._events, id)) continue;
          var config = this._events[id];
          if (config._isMultiTrigger || (only && config !== only && config._flowOf !== only.id) || (done && done[id]))
            continue;
          if (type === 'keydown' && config.keyConfig && config.keyConfig.key && e.key !== config.keyConfig.key)
            continue;

          if ((config.trigger === 'form-submit' ? 'submit' : config.trigger) !== type || !config.selector) continue;
          if (done) done[id] = true;
          try {
            var candidates = this._gatherCandidates(target, config.selector).filter(function (el) {
              return self._matchesSignals(el, config);
            });
            var matchedEl = this._resolveTarget(candidates, config);
            if (matchedEl && !this._isRecentDuplicate(config, matchedEl)) {
              this._handleEvent(config, e, matchedEl);
            }
          } catch (err) {
            // Un evento mal configurado no frena a los demás.
          }
        }
      },

      /**
       * Repite los clics y envíos que el tag de instalación anotó antes del
       * arranque. Cada uno se evalúa una sola vez por evento, con la ruta en la
       * que ocurrió, y se descarta cuando ya es viejo.
       */
      _replayEarly: function (only) {
        var now = Date.now();
        var kept = [];
        for (var i = 0; i < this._early.length; i++) {
          var item = this._early[i];
          if (!item.target || item.target.nodeType !== 1 || !(now - item.time < EARLY_MAX_AGE_MS)) continue;
          kept.push(item);
          replayPath = typeof item.path === 'string' ? item.path : null;
          try {
            this._dispatchInteraction(
              item.type,
              item.target,
              { type: item.type, target: item.target },
              only,
              item.done
            );
          } catch (e) {
            // Un clic que no se puede repetir no frena los demás.
          } finally {
            replayPath = null;
          }
        }
        this._early = kept;
      },

      // ═══════════════════════════════════════════════════════════════
      // MUTATION OBSERVER (contenido dinámico)
      // ═══════════════════════════════════════════════════════════════

      _setupMutationObserver: function () {
        if (this._observer) return;
        var self = this;
        // http-request se excluye acá también: no se resuelve por delegación
        // ni bindeo directo, se resuelve por intercepción de red.
        var excluded = DELEGATABLE_TRIGGERS.concat(['http-request']);

        this._observer = new MutationObserver(function (mutations) {
          // Una pasada por tanda de cambios, no una por cada cambio: un redibujado trae cientos.
          var added = false;
          for (var m = 0; m < mutations.length && !added; m++) {
            added = mutations[m].type === 'childList' && mutations[m].addedNodes.length > 0;
          }
          for (var i = 0; i < (added ? 1 : 0); i++) {
            for (var id in self._events) {
              if (!Object.prototype.hasOwnProperty.call(self._events, id)) continue;
              var cfg = self._events[id];
              // element-visible no se bindea (no hay evento DOM que escuchar):
              // se re-observa. Antes caía en `_bindDirectly`, que le colgaba un
              // listener de un evento que no existe, ensuciaba el DOM del
              // cliente con `data-tracker-bound-*` y no observaba nada nuevo:
              // el selector quedaba resuelto una sola vez, al registrar.
              if (cfg.trigger === 'element-visible') {
                self._observeVisibilityTargets(cfg);
                continue;
              }
              if (cfg._isMultiTrigger || includes(SELF_OBSERVED_TRIGGERS, cfg.trigger)) continue;
              if (!includes(excluded, cfg.trigger)) self._bindDirectly(cfg);
            }
          }
        });

        this._observer.observe(document.body, { childList: true, subtree: true });
      },

      /** Vincula directamente un evento a elementos que no se pueden resolver por delegación. */
      _bindDirectly: function (config) {
        if (!config.selector) return;
        var self = this;
        var elements = document.querySelectorAll(config.selector);
        for (var i = 0; i < elements.length; i++) {
          var el = elements[i];
          var attr = 'data-tracker-bound-' + config.id;
          if (el.hasAttribute(attr)) continue;
          el.setAttribute(attr, 'true');
          el.addEventListener(
            config.trigger,
            (function (element) {
              return function (e) {
                self._handleEvent(config, e, element);
              };
            })(el)
          );
        }
      },

      // ═══════════════════════════════════════════════════════════════
      // TRIGGERS ESPECIALES
      // ═══════════════════════════════════════════════════════════════

      _setupElementVisibility: function (config) {
        if (!config.selector) return;
        if (typeof IntersectionObserver === 'undefined') {
          if (this._debug)
            console.warn('[Tracker]', config.id, 'IntersectionObserver no disponible: element-visible omitido');
          return;
        }
        var self = this;
        // El observer queda guardado en el config para poder re-observar los
        // elementos que aparezcan después del registro (MutationObserver).
        config._visibilityObserver = new IntersectionObserver(
          function (entries) {
            for (var i = 0; i < entries.length; i++) {
              if (entries[i].isIntersecting) self._handleEvent(config, {}, entries[i].target);
            }
          },
          { threshold: VISIBILITY_THRESHOLD }
        );
        config._observedElements = [];

        this._observeVisibilityTargets(config);
      },

      /**
       * Observa los elementos que matcheen el selector del config, una sola
       * vez por elemento. La usan el registro inicial y el MutationObserver:
       * así un elemento que aparece DESPUÉS del registro también se observa
       * (antes el selector se resolvía solo al registrar y ese elemento
       * quedaba sin trackear — era un límite conocido del SDK).
       */
      _observeVisibilityTargets: function (config) {
        if (!config._visibilityObserver || !config.selector) return;
        var elements;
        try {
          elements = document.querySelectorAll(config.selector);
        } catch (e) {
          return;
        }
        for (var i = 0; i < elements.length; i++) {
          if (includes(config._observedElements, elements[i])) continue;
          config._observedElements.push(elements[i]);
          config._visibilityObserver.observe(elements[i]);
        }
      },

      /**
       * page-view: por default confía en que el trigger del tag de GTM ya
       * disparó en el momento correcto. `filters.pageFilter.spa: true` es
       * la ÚNICA situación donde el motor detecta navegación por su cuenta
       * (history.pushState/popstate) — un trigger tradicional de GTM no
       * cubre eso.
       *
       * Momento de disparo de la vista inicial: si ningún parámetro del evento
       * depende del DOM renderizado (`_needsRenderedDom`), dispara en
       * `DOMContentLoaded` — más rápido, sin esperar imágenes/subrecursos, y
       * sin perder al visitante que rebota en ese hueco. Si algún parámetro sí
       * depende del DOM, espera `load`, con el fallback de
       * `visibilitychange` -> `hidden` para no perder el page-view de un
       * rebote. El flag evita que dispare dos veces.
       */
      _setupPageView: function (config) {
        var self = this;
        var isSPA = config.filters && config.filters.pageFilter && config.filters.pageFilter.spa;
        var needsDom = self._needsRenderedDom(config.parameters);
        var initialFired = false;

        var handlePageView = function () {
          if (config.filters && config.filters.pageFilter && config.filters.pageFilter.enabled) {
            if (!self._checkPageFilter(config.filters.pageFilter)) return;
          }
          self._handleEvent(config, {}, document.body);
        };

        var fireInitialOnce = function () {
          if (initialFired) return;
          initialFired = true;
          whenActivated(handlePageView);
        };

        // Al volver con «Atrás», el navegador puede mostrar la página guardada sin cargarla de nuevo:
        // es una vista más, igual que si la hubiera cargado.
        global.addEventListener('pageshow', function (e) {
          if (e.persisted) handlePageView();
        });

        if (isSPA) {
          // Un page-view con `spa: true` asume que corre con `<body>` ya
          // existente (el motor arranca después del parseo), así que dispara
          // ya: la navegación inicial es una vista más.
          if (needsDom && document.readyState === 'loading')
            document.addEventListener('DOMContentLoaded', fireInitialOnce);
          else self._fireInitial(fireInitialOnce);
          self._patchHistoryPushState(handlePageView, config.id);
        } else if (!needsDom) {
          if (document.readyState !== 'loading') {
            self._fireInitial(fireInitialOnce);
          } else {
            document.addEventListener('DOMContentLoaded', fireInitialOnce);
          }
        } else if (document.readyState === 'complete') {
          self._fireInitial(fireInitialOnce);
        } else {
          global.addEventListener('load', fireInitialOnce, { once: true });
          document.addEventListener('visibilitychange', function onHidden() {
            if (document.visibilityState === 'hidden') {
              fireInitialOnce();
              document.removeEventListener('visibilitychange', onHidden);
            }
          });
        }
      },

      _setupPostMessage: function (config) {
        var self = this;
        global.addEventListener('message', function (e) {
          var message = self._readMessage(config.postMessageConfig, e);
          if (!message) return;
          self._lastPostMessageData = message.data;
          self._handleEvent(config, e, document.body);
        });
      },

      /**
       * Decide si un mensaje de otra ventana es el que se espera y lo deja listo para leer.
       * Un mensaje que llega como texto JSON se convierte. `typeKey` dice dónde está su tipo
       * (`type` por defecto) y `origins` limita de qué sitios se acepta.
       */
      _readMessage: function (pc, e) {
        pc = pc || {};
        if (pc.origins && pc.origins.length) {
          var allowed = false;
          for (var i = 0; i < pc.origins.length; i++) {
            if (pc.origins[i] === e.origin) allowed = true;
          }
          if (!allowed) return null;
        }
        var data = e.data;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch (err) {
            // Un texto suelto se compara tal cual.
          }
        }
        if (pc.messageType) {
          var actual = data && typeof data === 'object' ? this._extractPathFromValue(data, pc.typeKey || 'type') : data;
          if (actual !== pc.messageType) return null;
        }
        return { data: data };
      },

      /**
       * El evento nativo `storage` no avisa en la pestaña que escribe, así que se avisa acá. Se
       * envuelve el método del prototipo y no el del objeto: asignar `localStorage.setItem` guarda
       * además una clave «setItem» entre los datos del sitio.
       */
      _watchStorage: function (storageType) {
        if (this._storageSetItemPatched[storageType]) return;
        this._storageSetItemPatched[storageType] = true;
        var watched = resolveStorage(storageType);
        if (!watched) return;
        try {
          // Restos que dejaron versiones anteriores.
          var leftover = watched.getItem('setItem');
          if (leftover && leftover.indexOf('function') === 0 && leftover.indexOf('storageArea') !== -1)
            watched.removeItem('setItem');
        } catch (e) {}

        var self = this;
        if (this._storagePatched || typeof Storage !== 'function') return;
        this._storagePatched = true;
        var original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          // Solo lo propio va protegido. La escritura se hace tal cual, para que el sitio vea su
          // propio error (una cuota excedida es suya) y ninguno nuevo.
          var area = null;
          var prev = null;
          try {
            area =
              this === resolveStorage('localStorage')
                ? 'localStorage'
                : this === resolveStorage('sessionStorage')
                  ? 'sessionStorage'
                  : null;
            if (area && self._storageSetItemPatched[area]) prev = this.getItem(k);
            else area = null;
          } catch (e) {
            area = null;
          }
          var result = original.apply(this, arguments);
          if (area && prev !== String(v)) {
            try {
              global.dispatchEvent(
                new StorageEvent('storage', { key: String(k), oldValue: prev, newValue: String(v), storageArea: this })
              );
            } catch (e) {}
          }
          return result;
        };
      },

      _setupStorageChange: function (config) {
        var sc = config.storageChangeConfig;
        if (!sc || !sc.storageType) return;
        var self = this;
        var storageType = sc.storageType;
        var key = sc.key;

        if (storageType === 'cookie') {
          var lastValue = getCookieString();
          setInterval(function () {
            var current = getCookieString();
            if (current === lastValue) return;
            var prev = lastValue;
            lastValue = current;
            var readCookie = function (str, k) {
              var match = str.split('; ').filter(function (row) {
                return row.indexOf(k + '=') === 0;
              })[0];
              return match ? match.split('=')[1] : null;
            };
            if (!key || readCookie(prev, key) !== readCookie(current, key)) {
              self._handleEvent(config, {}, document.body);
            }
          }, STORAGE_POLL_MS);
          return;
        }

        var storageObj = resolveStorage(storageType);

        global.addEventListener('storage', function (e) {
          if (e.storageArea !== storageObj) return;
          if (key && e.key !== key) return;
          if (!key && e.key && String(e.key).indexOf(OWN_KEY_PREFIX) === 0) return;
          if (!self._storageChangePasses(sc, e)) return;
          self._handleEvent(config, e, document.body);
        });

        // El parche se instala UNA sola vez por storage: con dos eventos
        // `storage-change` sobre el mismo storage, envolver `setItem` de nuevo
        // dejaba wraps anidados y una sola escritura disparaba N StorageEvent
        // sintéticos — cada listener los recibía todos y los eventos salían
        // duplicados (la dedup por `duplicateConfig` no siempre los absorbe).
        this._watchStorage(storageType);
      },

      /**
       * Parchea `history.pushState` **y** `history.replaceState` para detectar
       * navegación SPA — SOLO se llama cuando un evento pidió explícitamente
       * `pageFilter.spa: true`.
       *
       * Dos bugs reales que esto corrige:
       *  - `replaceState` no se parcheaba: frameworks modernos (Next, Nuxt,
       *    React Router) navegan con replaceState cuando la vista cambia sin
       *    agregar una entrada al historial (filtros, tabs), así que esas
       *    page-views se perdían. El trigger "History Change" de GTM escucha
       *    los dos métodos.
       *  - solo el PRIMER evento con `spa: true` recibía su notificación: la
       *    guardia de "ya parcheado" cortaba antes de registrar el callback
       *    del segundo. Ahora los callbacks viven en `_historyCallbacks`
       *    (indexados por evento) y el parche —instalado una sola vez— los
       *    notifica a todos.
       *
       * Falso positivo a tener en cuenta: hay sitios que usan `replaceState`
       * para sincronizar query params sin cambiar de vista, así que un evento
       * con `spa: true` cuenta cada uno de esos cambios como page-view.
       */
      _patchHistoryPushState: function (callback, key) {
        this._historyCallbacks[key] = callback;
        if (this._watchingRoutes) return;
        this._watchingRoutes = true;

        var self = this;
        var lastHref = location.href;
        var pending = false;
        var notify = function () {
          pending = false;
          for (var id in self._historyCallbacks) {
            if (!Object.prototype.hasOwnProperty.call(self._historyCallbacks, id)) continue;
            try {
              self._historyCallbacks[id]();
            } catch (e) {
              // Una notificación que falla no puede cortar a las demás.
            }
          }
        };
        var flush = function () {
          if (pending) notify();
        };
        var changed = function () {
          // Muchos enrutadores vuelven a escribir la misma dirección: eso no es otra vista.
          if (location.href === lastHref) return;
          lastHref = location.href;
          pending = true;
          // El sitio suele poner el título nuevo en la misma tarea, después de cambiar la dirección.
          if (typeof Promise === 'function') Promise.resolve().then(flush);
          else setTimeout(flush, 0);
        };
        var applyPatch = function (method) {
          // Sin Proxy (navegadores antiguos) se envuelve con una función común.
          if (typeof Proxy !== 'function') {
            return function () {
              flush();
              var plainResult = method.apply(this, arguments);
              changed();
              return plainResult;
            };
          }
          return new Proxy(method, {
            apply: function (target, thisArg, args) {
              // Una vista pendiente se cuenta con su dirección, antes de que cambie otra vez.
              flush();
              var result = Reflect.apply(target, thisArg, args);
              changed();
              return result;
            },
          });
        };

        if (history.replaceState) history.replaceState = applyPatch(history.replaceState);
        history.pushState = applyPatch(history.pushState);
        global.addEventListener('popstate', changed);
      },

      // ═══════════════════════════════════════════════════════════════
      // INTERCEPCIÓN DE RED
      // ═══════════════════════════════════════════════════════════════

      _setupNetworkInterception: function () {
        if (this._networkIntercepted) return;
        this._networkIntercepted = true;
        var self = this;

        var addToHistory = function (data) {
          self._lastHTTPData = data;
          self._networkHistory.unshift(data);
          if (self._networkHistory.length > NETWORK_HISTORY_MAX) self._networkHistory.pop();
        };

        var originalFetch = global.fetch;
        // Sin fetch nativo no se define uno propio: el sitio puede estar
        // comprobando su ausencia para cargar un polyfill.
        if (typeof originalFetch === 'function')
          global.fetch = function () {
            var args = arguments;
            var input = args[0];
            var init = args[1];
            // `fetch` también recibe un Request o un URL: siempre se compara un texto.
            var isRequest = !!input && typeof input === 'object' && typeof input.url === 'string';
            var url = isRequest ? input.url : String(input);
            var method = String((init && init.method) || (isRequest && input.method) || 'GET');
            var requestPayload = init && init.body;

            var promise = originalFetch.apply(this, args);
            promise.then(
              function (res) {
                var httpData = {
                  url: url,
                  method: method.toUpperCase(),
                  status: res.status,
                  requestPayload: requestPayload,
                  responseHeaders: {},
                };
                try {
                  res.headers.forEach(function (value, name) {
                    httpData.responseHeaders[name] = value;
                  });
                } catch (e) {}

                if (self._needsResponseBody(url, method, res.status)) {
                  res
                    .clone()
                    .json()
                    .then(function (json) {
                      var withBody = {};
                      for (var k in httpData) withBody[k] = httpData[k];
                      withBody.responseBody = json;
                      addToHistory(withBody);
                      self._checkNetworkMatch('fetch', url, httpData);
                    })
                    .catch(function () {
                      res
                        .clone()
                        .text()
                        .then(
                          function (text) {
                            var withBody = {};
                            for (var k in httpData) withBody[k] = httpData[k];
                            withBody.responseBody = text;
                            addToHistory(withBody);
                            self._checkNetworkMatch('fetch', url, httpData);
                          },
                          function () {
                            // Sin cuerpo legible igual se registra la petición.
                            addToHistory(httpData);
                            self._checkNetworkMatch('fetch', url, httpData);
                          }
                        );
                    });
                } else {
                  addToHistory(httpData);
                  self._checkNetworkMatch('fetch', url, httpData);
                }
              },
              function () {}
            );

            return promise;
          };

        var originalXHROpen = global.XMLHttpRequest.prototype.open;
        global.XMLHttpRequest.prototype.open = function (method, url) {
          this._trackerUrl = url;
          this._trackerMethod = method;
          return originalXHROpen.apply(this, arguments);
        };

        var originalXHRSend = global.XMLHttpRequest.prototype.send;
        global.XMLHttpRequest.prototype.send = function (body) {
          var xhr = this;
          var method = String(this._trackerMethod || 'GET').toUpperCase();
          // `open` también acepta un objeto URL: siempre se compara un texto.
          var url = String(this._trackerUrl);

          this.addEventListener('load', function () {
            var responseHeaders = {};
            try {
              var headersText = xhr.getAllResponseHeaders();
              var lines = headersText.trim().split(/[\r\n]+/);
              for (var i = 0; i < lines.length; i++) {
                var idx = lines[i].indexOf(': ');
                if (idx > -1) responseHeaders[lines[i].slice(0, idx).toLowerCase()] = lines[i].slice(idx + 2);
              }
            } catch (e) {}

            var httpData = {
              url: url,
              method: method,
              status: xhr.status,
              requestPayload: body,
              responseHeaders: responseHeaders,
            };

            // `responseText` solo existe con responseType '' o 'text' (con otro
            // tipo lanza InvalidStateError); con 'json' el cuerpo ya viene en `response`.
            var responseType = xhr.responseType || '';
            if (
              self._needsResponseBody(url, method, xhr.status) &&
              (responseType === '' || responseType === 'text' || responseType === 'json')
            ) {
              var withBody = {};
              for (var k in httpData) withBody[k] = httpData[k];
              if (responseType === 'json') {
                withBody.responseBody = xhr.response;
              } else {
                try {
                  withBody.responseBody = JSON.parse(xhr.responseText);
                } catch (e) {
                  withBody.responseBody = xhr.responseText;
                }
              }
              addToHistory(withBody);
            } else {
              addToHistory(httpData);
            }

            self._checkNetworkMatch('xhr', url, httpData);
          });

          return originalXHRSend.apply(this, arguments);
        };
      },

      /** ¿El pedido es el que espera este trigger de red? `type` solo limita si se conoce. */
      _matchesXhrConfig: function (config, url, method, status, type) {
        var xhrConfig = config.xhrConfig || {};
        if (url.indexOf(xhrConfig.endpoint || '') === -1) return false;
        if (xhrConfig.method && xhrConfig.method !== 'ANY' && xhrConfig.method !== (method || '').toUpperCase())
          return false;
        if (xhrConfig.statusCodes && xhrConfig.statusCodes.length && !includes(xhrConfig.statusCodes, status))
          return false;
        return !type || !xhrConfig.requestType || xhrConfig.requestType === type;
      },

      /**
       * El cuerpo de una respuesta se lee solo si algún evento lo usa: copiarlo
       * siempre costaría memoria y no termina nunca en una respuesta continua.
       */
      _needsResponseBody: function (url, method, status) {
        for (var id in this._events) {
          if (!Object.prototype.hasOwnProperty.call(this._events, id)) continue;
          var config = this._events[id];
          var isTrigger =
            includes(NETWORK_TRIGGERS, config.trigger) && this._matchesXhrConfig(config, url, method, status);
          if (isTrigger && config.xhrConfig && config.xhrConfig.captureResponse) return true;

          var parameters = config.parameters || [];
          for (var i = 0; i < parameters.length; i++) {
            if (parameters[i].source !== 'httpResponseData') continue;
            var filter = parameters[i].httpUrlFilter;
            if (filter ? url.indexOf(filter) !== -1 : isTrigger) return true;
          }
        }
        return false;
      },

      _checkNetworkMatch: function (type, url, data) {
        for (var id in this._events) {
          if (!Object.prototype.hasOwnProperty.call(this._events, id)) continue;
          var config = this._events[id];
          if (config._isMultiTrigger) continue;
          if (!includes(NETWORK_TRIGGERS, config.trigger)) continue;
          if (this._matchesXhrConfig(config, url, data.method, data.status, type))
            this._handleEvent(config, {}, document.body);
        }

        for (var multiId in this._events) {
          if (!Object.prototype.hasOwnProperty.call(this._events, multiId)) continue;
          var multiConfig = this._events[multiId];
          if (!multiConfig._isMultiTrigger) continue;
          if (!includes(NETWORK_TRIGGERS, multiConfig.trigger)) continue;

          var multiState = this._multiTriggerState[multiConfig.id];
          if (!multiState || multiState.triggered) continue;

          if (!this._matchesXhrConfig(multiConfig, url, data.method, data.status, type)) continue;

          this._handleMultiTriggerLogic(
            multiConfig,
            multiConfig.id,
            multiState,
            multiConfig._multiTriggerIndex,
            multiConfig._multiTriggerMode,
            {},
            document.body
          );
        }
      },

      // ═══════════════════════════════════════════════════════════════
      // MANEJO DE EVENTOS
      // ═══════════════════════════════════════════════════════════════

      /**
       * Lo que pasa cuando se cumple el trigger de un evento, en orden: filtros de página y sección,
       * espera (`delayMs`, `waitFor`), paso de un flujo o condiciones (`when`), frecuencia y envío.
       */
      _handleEvent: function (config, event, element) {
        try {
          var filters = config.filters;
          if (filters && filters.pageFilter && filters.pageFilter.enabled && !this._checkPageFilter(filters.pageFilter))
            return;
          if (
            filters &&
            filters.sectionFilter &&
            filters.sectionFilter.enabled &&
            !this._checkSectionFilter(filters.sectionFilter, element)
          )
            return;

          if (config._notify) return config._notify(event, element);

          var self = this;
          var triggerId = config._currentTriggerId;
          this._afterWait(config, element, triggerId, function () {
            if (config._flowOf) return self._advanceFlow(config, event, element, triggerId);
            if (config.when && !self._conditionsPass(config.when, element, triggerId))
              return self._note(config.id, 'when');
            if (!self._frequencyAllows(config)) return self._note(config.id, 'frequency');
            self._emit(config, event, element, triggerId);
          });
        } catch (err) {
          if (this._debug) console.warn('Tracker Exception:', err, config);
        }
      },

      /** Lee los parámetros, envía el evento (salvo `emit: false`) y aplica memoria y limpieza. */
      _emit: function (config, event, element, triggerId) {
        var eventType = config.eventType;
        var name = config.name;
        var parameters = config.parameters || [];
        var storageConfigs = config.storageConfigs;
        var deleteStorageConfigs = config.deleteStorageConfigs;

        if (this._isDuplicate(config)) return this._note(config.id, 'duplicate');

        var initDeletes = filterByTiming(deleteStorageConfigs, 'init');
        if (initDeletes.length > 0) this._deleteStorageItems(initDeletes);

        if (eventType === 'ecommerce') {
          var extracted = this._extractEcommerceParams(element, parameters, triggerId);
          var merged = {};
          for (var k1 in extracted.eventData) merged[k1] = extracted.eventData[k1];
          for (var k2 in extracted.ecommerce) merged[k2] = extracted.ecommerce[k2];
          this._saveStorage(storageConfigs, merged);

          var afterDeletesEco = filterByTiming(deleteStorageConfigs, 'after');
          if (afterDeletesEco.length > 0) this._deleteStorageOnComplete(afterDeletesEco);

          if (config.emit !== false && this._dispatcher)
            this._dispatcher.ecommerce(name, extracted.eventData, extracted.ecommerce);
        } else {
          var payload = this._extractParams(element, parameters, triggerId);
          this._saveStorage(storageConfigs, payload);

          var afterDeletes = filterByTiming(deleteStorageConfigs, 'after');
          if (afterDeletes.length > 0) this._deleteStorageOnComplete(afterDeletes);

          if (config.emit !== false && this._dispatcher) this._dispatcher.track(name, payload);
        }
        this._countFrequency(config);
        this._applyMemory(config.remember, element, triggerId, 'user');
        this._cleanup(config.cleanup, config.id);
        this._note(config.id, config.emit === false ? 'done' : 'emitted');
      },

      // ═══════════════════════════════════════════════════════════════
      // BLOQUES: ESPERA, CONDICIONES, MEMORIA, LIMPIEZA, FRECUENCIA Y FLUJOS
      // ═══════════════════════════════════════════════════════════════
      // Nada de esto conoce un caso concreto. Un evento combina los bloques que
      // necesite: esperar a que el sitio termine, exigir una condición, recordar
      // un dato para después, limpiar lo que ya no sirve o encadenar varios pasos.

      /** Deja constancia de una decisión, para poder explicar por qué un evento salió o no. */
      _note: function (id, reason, detail) {
        this._trace.push({ id: id, reason: reason, detail: detail === undefined ? null : detail, at: now() });
        if (this._trace.length > TRACE_MAX) this._trace.shift();
        if (this._debug) console.debug('[Tracker]', id, reason, detail === undefined ? '' : detail);
      },

      getTrace: function () {
        return this._trace.slice();
      },

      /** Solo para pruebas: adelanta el reloj del SDK y revisa los vencimientos. */
      advanceTime: function (ms) {
        global.__trackerClockOffset = (Number(global.__trackerClockOffset) || 0) + (Number(ms) || 0);
        this._sweepFlows();
      },

      /** `delayMs` espera un tiempo fijo; `waitFor` espera hasta que un dato exista. */
      _afterWait: function (config, element, triggerId, next) {
        var self = this;
        var wait = config.waitFor;
        var delay = Math.min(Number(config.delayMs) || 0, 10000);
        var run = function () {
          try {
            next();
          } catch (err) {
            if (self._debug) console.warn('Tracker Exception:', err, config);
          }
        };
        var start = function () {
          if (!wait) return run();
          var until = Date.now() + Math.min(Number(wait.timeoutMs) || 3000, 30000);
          var poll = function () {
            var ready = false;
            try {
              ready = !isEmpty(self._resolve(wait, element, triggerId));
            } catch (err) {
              ready = false;
            }
            if (ready) return run();
            if (Date.now() >= until) return self._note(config.id, 'waitFor');
            setTimeout(poll, 100);
          };
          poll();
        };
        if (delay > 0) setTimeout(start, delay);
        else start();
      },

      /** Un valor fijo, un dato recordado (`{ remembered }`) o cualquier fuente (`{ source, ... }`). */
      _resolve: function (spec, element, triggerId) {
        if (spec === null || spec === undefined) return '';
        if (typeof spec !== 'object') return spec;
        if (spec.remembered !== undefined) return this._memoryGet(spec.remembered);
        if (spec.source) return this._extractSingleParam(element || document.body, spec, triggerId);
        return '';
      },

      _toAmount: function (value) {
        if (typeof value === 'number') return value;
        var text = String(isEmpty(value) ? '' : value)
          .replace(/[^\d.,-]/g, '')
          .replace(/[.,]+$/, '');
        var dot = text.lastIndexOf('.');
        var comma = text.lastIndexOf(',');
        var decimal = Math.max(dot, comma);
        if (decimal >= 0) {
          // Con los dos signos, el último es el decimal. Con uno solo, agrupa miles si se repite o si
          // deja tres cifras detrás: «1,250» es mil doscientos cincuenta y «0.125» no.
          var groups = text.split(/[.,]/);
          var thousands =
            (dot < 0 || comma < 0) && (groups.length > 2 || (groups[1].length === 3 && !/^-?0?$/.test(groups[0])));
          text = thousands
            ? groups.join('')
            : text.slice(0, decimal).replace(/[.,]/g, '') + '.' + text.slice(decimal + 1);
        }
        return text === '' ? NaN : Number(text);
      },

      _sameText: function (a, b) {
        return this._normalize(String(isEmpty(a) ? '' : a)) === this._normalize(String(isEmpty(b) ? '' : b));
      },

      /** Todas tienen que cumplirse. Cada una admite `any`, `all` y `not` para combinar. */
      _conditionsPass: function (conditions, element, triggerId) {
        for (var i = 0; i < conditions.length; i++) {
          if (!this._conditionPasses(conditions[i], element, triggerId)) return false;
        }
        return true;
      },

      _conditionPasses: function (c, element, triggerId) {
        if (!c) return true;
        if (c.all) return this._conditionsPass(c.all, element, triggerId);
        if (c.not) return !this._conditionPasses(c.not, element, triggerId);
        if (c.any) {
          for (var i = 0; i < c.any.length; i++) {
            if (this._conditionPasses(c.any[i], element, triggerId)) return true;
          }
          return false;
        }
        var self = this;
        var left = this._resolve(c.value, element, triggerId);
        var right = function (operand) {
          return self._resolve(operand, element, triggerId);
        };
        var text = this._normalize(String(isEmpty(left) ? '' : left));
        var amount = this._toAmount(left);

        if (c.exists !== undefined && !isEmpty(left) !== (c.exists === true)) return false;
        if (c.equals !== undefined && !this._sameText(left, right(c.equals))) return false;
        if (c.notEquals !== undefined && this._sameText(left, right(c.notEquals))) return false;
        if (c.contains !== undefined && text.indexOf(this._normalize(String(right(c.contains)))) === -1) return false;
        if (c.notContains !== undefined && text.indexOf(this._normalize(String(right(c.notContains)))) !== -1)
          return false;
        if (c.matches !== undefined) {
          try {
            if (!new RegExp(c.matches, 'i').test(String(isEmpty(left) ? '' : left))) return false;
          } catch (err) {
            return false;
          }
        }
        if (c.oneOf !== undefined) {
          var found = false;
          for (var j = 0; j < c.oneOf.length; j++) {
            if (this._sameText(left, right(c.oneOf[j]))) found = true;
          }
          if (!found) return false;
        }
        if (c.greaterThan !== undefined && !(amount > this._toAmount(right(c.greaterThan)))) return false;
        if (c.lessThan !== undefined && !(amount < this._toAmount(right(c.lessThan)))) return false;
        if (c.atLeast !== undefined && !(amount >= this._toAmount(right(c.atLeast)))) return false;
        if (c.atMost !== undefined && !(amount <= this._toAmount(right(c.atMost)))) return false;
        if (c.near !== undefined && !(Math.abs(amount - this._toAmount(right(c.near))) <= (Number(c.tolerance) || 0)))
          return false;
        return true;
      },

      // ─── Memoria ──────────────────────────────────────────────────────
      // Alcances: `flow` (el recorrido en curso), `page` (hasta recargar),
      // `session` (la pestaña) y `user` (el navegador).

      _memoryStore: function (scope) {
        try {
          var store = JSON.parse(
            storageGet(scope === 'session' ? 'sessionStorage' : 'localStorage', OWN_KEY_PREFIX + 'memory') || '{}'
          );
          return store && typeof store === 'object' ? store : {};
        } catch (err) {
          return {};
        }
      },

      _memoryWrite: function (scope, store) {
        var names = [];
        for (var name in store) {
          if (Object.prototype.hasOwnProperty.call(store, name)) names.push(name);
        }
        // Con el tope alcanzado se va lo más viejo.
        names.sort(function (a, b) {
          return (store[a].t || 0) - (store[b].t || 0);
        });
        while (names.length > MEMORY_MAX) delete store[names.shift()];
        var type = scope === 'session' ? 'sessionStorage' : 'localStorage';
        if (names.length === 0) storageRemove(type, OWN_KEY_PREFIX + 'memory');
        else storageSet(type, OWN_KEY_PREFIX + 'memory', JSON.stringify(store));
      },

      _memoryGet: function (name) {
        if (this._activeRun && this._activeRun.m && !isEmpty(this._activeRun.m[name])) return this._activeRun.m[name];
        if (!isEmpty(this._pageMemory[name])) return this._pageMemory[name];
        var scopes = ['session', 'user'];
        for (var i = 0; i < scopes.length; i++) {
          var entry = this._memoryStore(scopes[i])[name];
          if (entry && (!entry.e || entry.e > now()) && !isEmpty(entry.v)) return entry.v;
        }
        return '';
      },

      _memorySet: function (name, value, scope, expiresMs) {
        if (!name || isEmpty(value)) return;
        if (typeof value === 'string') value = value.slice(0, VALUE_MAX);
        if (scope === 'flow' && this._activeRun) this._activeRun.m[name] = value;
        else if (scope === 'page' || scope === 'flow') this._pageMemory[name] = value;
        else {
          var store = this._memoryStore(scope);
          store[name] = { v: value, t: now(), e: Number(expiresMs) > 0 ? now() + Number(expiresMs) : 0 };
          this._memoryWrite(scope, store);
        }
      },

      /** `names`: una lista, o `'all'`. Se borra de todos los alcances. */
      _memoryForget: function (names) {
        var all = names === 'all';
        var list = all ? [] : names || [];
        var scopes = ['session', 'user'];
        for (var i = 0; i < scopes.length; i++) {
          var store = all ? {} : this._memoryStore(scopes[i]);
          for (var j = 0; j < list.length; j++) delete store[list[j]];
          this._memoryWrite(scopes[i], store);
        }
        if (all) this._pageMemory = {};
        for (var k = 0; k < list.length; k++) {
          delete this._pageMemory[list[k]];
          if (this._activeRun && this._activeRun.m) delete this._activeRun.m[list[k]];
        }
      },

      /** `remember: [{ as, source… | increment, scope, expiresMs }]`. */
      _applyMemory: function (items, element, triggerId, defaultScope) {
        if (!items) return;
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if (!item || !item.as) continue;
          var value;
          if (item.increment !== undefined)
            value = (Number(this._memoryGet(item.as)) || 0) + (Number(item.increment) || 0);
          else value = this._resolve(item, element, triggerId);
          this._memorySet(item.as, value, item.scope || defaultScope, item.expiresMs);
        }
      },

      // ─── Limpieza ─────────────────────────────────────────────────────

      /**
       * `cleanup: { forget, reset, removeStorage }`. `forget` borra datos recordados,
       * `reset` cierra recorridos de flujos (`'self'`, `'all'` o una lista de ids) y
       * `removeStorage` quita datos que guardó el sitio.
       */
      _cleanup: function (cleanup, ownId) {
        if (!cleanup) return;
        if (cleanup.forget) this._memoryForget(cleanup.forget);
        if (cleanup.reset) {
          var ids = [];
          if (cleanup.reset === 'self') ids = [ownId];
          else if (cleanup.reset === 'all') {
            for (var id in this._flows) {
              if (Object.prototype.hasOwnProperty.call(this._flows, id)) ids.push(id);
            }
          } else ids = cleanup.reset;
          for (var i = 0; i < ids.length; i++) this._writeRuns(ids[i], []);
        }
        var items = cleanup.removeStorage || [];
        for (var j = 0; j < items.length; j++) {
          if (!items[j] || !items[j].key) continue;
          if (items[j].storageType === 'cookie')
            setCookie(items[j].key + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/');
          else
            storageRemove(items[j].storageType === 'sessionStorage' ? 'sessionStorage' : 'localStorage', items[j].key);
        }
      },

      // ─── Frecuencia ───────────────────────────────────────────────────

      _frequencyKey: function (config) {
        return OWN_KEY_PREFIX + 'frequency';
      },

      _frequencyCount: function (config) {
        var per = config.frequency.per || 'page';
        if (per === 'page') return this._frequency[config.id] || 0;
        try {
          var store = JSON.parse(
            storageGet(per === 'session' ? 'sessionStorage' : 'localStorage', this._frequencyKey(config)) || '{}'
          );
          return Number(store[config.id]) || 0;
        } catch (err) {
          return 0;
        }
      },

      /** `frequency: { max, per }` con `per` en `page`, `session` o `user`. */
      _frequencyAllows: function (config) {
        if (!config.frequency) return true;
        return this._frequencyCount(config) < (Number(config.frequency.max) || 1);
      },

      _countFrequency: function (config) {
        if (!config.frequency) return;
        var per = config.frequency.per || 'page';
        var count = this._frequencyCount(config) + 1;
        if (per === 'page') {
          this._frequency[config.id] = count;
          return;
        }
        var type = per === 'session' ? 'sessionStorage' : 'localStorage';
        var store = {};
        try {
          store = JSON.parse(storageGet(type, this._frequencyKey(config)) || '{}') || {};
        } catch (err) {
          store = {};
        }
        store[config.id] = count;
        storageSet(type, this._frequencyKey(config), JSON.stringify(store));
      },

      // ─── Flujos ───────────────────────────────────────────────────────
      // `steps` encadena señales de cualquier tipo. El evento sale cuando se cumple
      // el último paso. Cada recorrido se guarda en el navegador con lo que recordó,
      // así sobrevive a un cambio de página, y vence con `within`. `otherwise`
      // envía otro evento cuando un recorrido vence sin terminar.

      _registerFlow: function (config) {
        this._flows[config.id] = config;
        for (var i = 0; i < config.steps.length; i++) {
          var step = config.steps[i];
          this._registerSingleTrigger({
            id: config.id + '__step' + i,
            trigger: step.trigger,
            selector: step.selector,
            selectorText: step.selectorText,
            selectorHref: step.selectorHref,
            filters: step.filters || config.filters,
            xhrConfig: step.xhrConfig,
            postMessageConfig: step.postMessageConfig,
            storageChangeConfig: step.storageChangeConfig,
            attributeChangeConfig: step.attributeChangeConfig,
            scrollConfig: step.scrollConfig,
            visibleConfig: step.visibleConfig,
            timerConfig: step.timerConfig,
            keyConfig: step.keyConfig,
            delayMs: step.delayMs,
            waitFor: step.waitFor,
            _flowOf: config.id,
            _flowStep: i,
          });
        }
        this._sweepFlows();
        if (!this._flowTimer) {
          var self = this;
          this._flowTimer = setInterval(function () {
            self._sweepFlows();
          }, FLOW_SWEEP_MS);
        }
      },

      _readRuns: function (id) {
        try {
          var runs = JSON.parse(storageGet('localStorage', OWN_KEY_PREFIX + 'flow_' + id) || '[]');
          return Object.prototype.toString.call(runs) === '[object Array]' ? runs : [];
        } catch (err) {
          return [];
        }
      },

      _writeRuns: function (id, runs) {
        if (runs.length === 0) storageRemove('localStorage', OWN_KEY_PREFIX + 'flow_' + id);
        else storageSet('localStorage', OWN_KEY_PREFIX + 'flow_' + id, JSON.stringify(runs.slice(-FLOW_MAX_RUNS)));
      },

      /** Evalúa algo con la memoria de un recorrido a mano. */
      _withRun: function (run, work) {
        var previous = this._activeRun;
        this._activeRun = run;
        try {
          return work();
        } finally {
          this._activeRun = previous;
        }
      },

      _advanceFlow: function (stepConfig, event, element, triggerId) {
        var self = this;
        var flow = this._flows[stepConfig._flowOf];
        if (!flow) return;
        var index = stepConfig._flowStep;
        var step = flow.steps[index];
        this._sweepFlows();
        var runs = this._readRuns(flow.id);
        var passes = function (run) {
          return self._withRun(run, function () {
            return !step.when || self._conditionsPass(step.when, element, triggerId);
          });
        };

        var run = null;
        if (index === 0) {
          var fresh = { s: 0, t: now(), m: {} };
          if (passes(fresh)) {
            run = fresh;
            runs.push(run);
          }
        } else {
          // El más reciente que esté esperando este paso y cumpla sus condiciones.
          for (var i = runs.length - 1; i >= 0 && !run; i--) {
            if (runs[i].s === index && passes(runs[i])) run = runs[i];
          }
        }
        if (!run) return this._note(flow.id, 'step-skipped', index);

        this._withRun(run, function () {
          self._applyMemory(step.remember, element, triggerId, 'flow');
          self._cleanup(step.cleanup, flow.id);
        });
        if (step.cleanup && step.cleanup.reset && this._readRuns(flow.id).length === 0) runs = [run];
        run.s = index + 1;
        this._note(flow.id, 'step', index);

        if (run.s < flow.steps.length) return this._writeRuns(flow.id, runs);

        // Terminó: se cierran este recorrido y los anteriores, que ya no pueden corresponder a otro final.
        var remaining = [];
        for (var j = 0; j < runs.length; j++) {
          if (runs[j] !== run && runs[j].t > run.t) remaining.push(runs[j]);
        }
        this._writeRuns(flow.id, remaining);
        this._withRun(run, function () {
          if (flow.when && !self._conditionsPass(flow.when, element, triggerId)) return self._note(flow.id, 'when');
          if (!self._frequencyAllows(flow)) return self._note(flow.id, 'frequency');
          self._emit(flow, event, element, triggerId);
        });
      },

      /** Quita los recorridos vencidos y, si el flujo lo pide, avisa de cada uno con `otherwise`. */
      _sweepFlows: function () {
        var self = this;
        for (var id in this._flows) {
          if (!Object.prototype.hasOwnProperty.call(this._flows, id)) continue;
          var flow = this._flows[id];
          var expires = Number(flow.within) > 0 ? Number(flow.within) : FLOW_EXPIRES_MS;
          var runs = this._readRuns(id);
          var alive = [];
          var expired = [];
          for (var i = 0; i < runs.length; i++) {
            if (now() - runs[i].t <= expires) alive.push(runs[i]);
            else expired.push(runs[i]);
          }
          if (expired.length === 0) continue;
          // Primero se guardan los vivos: el aviso no debe repetirse si algo falla después.
          this._writeRuns(id, alive);
          var otherwise = flow.otherwise;
          for (var j = 0; j < expired.length; j++) {
            this._note(id, 'expired', expired[j].s);
            if (!otherwise) continue;
            (function (run) {
              self._withRun(run, function () {
                if (otherwise.name && self._dispatcher) {
                  var payload = {};
                  if (otherwise.parameters)
                    payload = self._extractParams(document.body, otherwise.parameters, undefined);
                  else {
                    for (var key in run.m) {
                      if (Object.prototype.hasOwnProperty.call(run.m, key)) payload[key] = run.m[key];
                    }
                  }
                  self._dispatcher.track(otherwise.name, payload);
                }
                self._cleanup(otherwise.cleanup, id);
              });
            })(expired[j]);
          }
        }
      },

      // ═══════════════════════════════════════════════════════════════
      // EXTRACCIÓN DE PARÁMETROS
      // ═══════════════════════════════════════════════════════════════

      _extractEcommerceParams: function (element, parameters, triggerId) {
        var self = this;
        var eventDataParams = [];
        var ecommerceParams = [];
        var itemParams = [];

        for (var i = 0; i < parameters.length; i++) {
          var p = parameters[i];
          if (!p.paramType || p.paramType === 'event_data' || p.paramType === 'other') eventDataParams.push(p);
          else if (p.paramType === 'ecommerce') ecommerceParams.push(p);
          else if (p.paramType === 'item') itemParams.push(p);
        }

        var eventData = {};
        for (var j = 0; j < eventDataParams.length; j++) {
          var param = eventDataParams[j];
          var key = param.key || param.name;
          var val = self._extractSingleParam(element, param, triggerId);
          if (val !== '' && val !== null && val !== undefined) eventData[key] = val;
        }

        var ecommerceData = {};
        for (var kk = 0; kk < ecommerceParams.length; kk++) {
          var ep = ecommerceParams[kk];
          var ekey = ep.key || ep.name;
          var eval_ = self._extractSingleParam(element, ep, triggerId);
          if (eval_ !== '' && eval_ !== null && eval_ !== undefined) ecommerceData[ekey] = eval_;
        }

        if (itemParams.length === 0) {
          return { eventData: eventData, ecommerce: ecommerceData };
        }

        var items = [];
        var itemElements = this._findItemElements(element, itemParams);

        for (var m = 0; m < itemElements.length; m++) {
          var itemEl = itemElements[m];
          var itemData = {};
          for (var n = 0; n < itemParams.length; n++) {
            var ip = itemParams[n];
            var ikey = ip.key || ip.name;
            var ival = self._extractSingleParam(itemEl, ip);
            if (ival !== '' && ival !== null && ival !== undefined) itemData[ikey] = ival;
          }
          if (!isEmptyObject(itemData)) {
            itemData.index = m;
            items.push(itemData);
          }
        }

        if (items.length === 0) {
          var fallbackData = {};
          for (var f = 0; f < itemParams.length; f++) {
            var fp = itemParams[f];
            var fkey = fp.key || fp.name;
            var fval = self._extractSingleParam(element, fp);
            if (fval !== '' && fval !== null && fval !== undefined) fallbackData[fkey] = fval;
          }
          if (!isEmptyObject(fallbackData)) items = [fallbackData];
        }

        var ecommerceOut = {};
        for (var ek in ecommerceData) ecommerceOut[ek] = ecommerceData[ek];
        if (items.length > 0) ecommerceOut.items = items;

        return { eventData: eventData, ecommerce: ecommerceOut };
      },

      /**
       * Los productos de una lista o un carrito, o ninguno si el evento es de un
       * solo producto: cuando la acción ocurre dentro de él o sus datos no salen
       * del elemento. Los vecinos cualquiera (foto, título, precio) no son productos.
       */
      _findItemElements: function (element, itemParams) {
        var selectors = ['.product', '.item', '.cart-item', '.product-card', '[data-product]', '.product-item'];
        var container = element.parentElement;
        if (!container || !this._needsRenderedDom(itemParams) || element.closest(selectors.join(','))) return [];
        for (var i = 0; i < selectors.length; i++) {
          var found = container.querySelectorAll(selectors[i]);
          if (found.length > 1) return found;
        }
        return [];
      },

      /**
       * Extrae un parámetro. Si su fuente no trae nada, prueba en orden las de `fallbacks`.
       */
      _extractSingleParam: function (element, param, triggerId) {
        var value = this._extractSourceValue(element, param, triggerId);
        var alternatives = param.fallbacks;
        for (
          var i = 0;
          alternatives && i < alternatives.length && (value === '' || value === null || value === undefined);
          i++
        ) {
          if (alternatives[i] && alternatives[i].source)
            value = this._extractSourceValue(element, alternatives[i], triggerId);
        }
        if (param.transform) value = this._transform(value, param.transform);
        if (isEmpty(value) && param.default !== undefined) value = param.default;
        return value;
      },

      /**
       * Deja el dato en la forma que sirve. Los pasos se aplican en orden:
       * `extract` (patrón, con `group`), `replace` (`pattern` y `with`), `map` (tabla, con `otherwise`),
       * `split` (`by` y `pick`), `slice`, `trim`, `lower`, `upper`, `number`, `round` y `hash`.
       */
      _transform: function (value, steps) {
        for (var i = 0; i < steps.length; i++) {
          var step = steps[i];
          if (!step || isEmpty(value)) continue;
          var text = String(value);
          try {
            if (step.extract !== undefined) {
              var found = new RegExp(step.extract, 'i').exec(text);
              value = found ? found[step.group === undefined ? (found.length > 1 ? 1 : 0) : step.group] || '' : '';
            } else if (step.replace !== undefined) {
              value = text.replace(
                new RegExp(step.replace.pattern, 'gi'),
                step.replace.with === undefined ? '' : String(step.replace.with)
              );
            } else if (step.map !== undefined) {
              var key = this._normalize(text);
              var mapped;
              for (var name in step.map) {
                if (Object.prototype.hasOwnProperty.call(step.map, name) && this._normalize(name) === key)
                  mapped = step.map[name];
              }
              value = mapped !== undefined ? mapped : step.otherwise !== undefined ? step.otherwise : value;
            } else if (step.split !== undefined) {
              var parts = text.split(step.split.by === undefined ? ',' : step.split.by);
              var pick = Number(step.split.pick) || 0;
              value = parts[pick < 0 ? parts.length + pick : pick] || '';
            } else if (step.slice !== undefined) {
              value = text.slice(step.slice[0], step.slice[1]);
            } else if (step.trim) {
              value = text.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
            } else if (step.lower) {
              value = text.toLowerCase();
            } else if (step.upper) {
              value = text.toUpperCase();
            } else if (step.number) {
              var amount = this._toAmount(value);
              value = isNaN(amount) ? '' : amount;
            } else if (step.round !== undefined) {
              var factor = Math.pow(10, Number(step.round) || 0);
              var rounded = Math.round(this._toAmount(value) * factor) / factor;
              value = isNaN(rounded) ? '' : rounded;
            } else if (step.hash) {
              value = this._dispatcher && this._dispatcher.hash ? this._dispatcher.hash(this._normalize(text)) : '';
            }
          } catch (err) {
            value = '';
          }
        }
        return value;
      },

      /**
       * Lee una fuente. Soportadas (39):
       *   fixed, innerText, value, data-attribute, href, src, index,
       *   parent, grandparent, ancestor, localStorage, sessionStorage,
       *   cookie, postMessageData, httpResponseData, httpRequestPayload,
       *   pageUrl, pagePath, pageHostname, urlParam, pathSegment,
       *   storageChangeDelta, storagePreviousValue, generatedId, remembered,
       *   timestamp, flowElapsedMs, computed, attribute, selectedText, checked,
       *   pageTitle, referrer, viewportWidth, meta, windowVariable, dataLayer,
       *   count, labelValue.
       */
      _extractSourceValue: function (element, param, triggerId) {
        var source = param.source;
        var paramValue = param.value;
        var elementSelector = param.elementSelector;
        var storageKey = param.storageKey;
        var paramPath = param.capturedValue;
        var filter = param.httpUrlFilter;
        var value = '';

        // El dato puede estar en otro elemento: uno cualquiera de la página (`targetSelector`)
        // o uno dentro del contenedor del elemento (`childSelector`).
        if (
          (param.targetSelector || param.childSelector) &&
          (source === 'innerText' ||
            source === 'value' ||
            source === 'data-attribute' ||
            source === 'href' ||
            source === 'src' ||
            source === 'attribute' ||
            source === 'selectedText' ||
            source === 'checked')
        ) {
          var found = null;
          try {
            if (param.targetSelector) found = document.querySelector(param.targetSelector);
            else {
              var base = elementSelector && element && element.closest ? element.closest(elementSelector) : element;
              found = base && base.querySelector ? base.querySelector(param.childSelector) : null;
            }
          } catch (e) {
            found = null;
          }
          if (!found) return '';
          element = found;
          elementSelector = null;
        }

        if (source === 'fixed') {
          value =
            triggerId && param.triggerValues && param.triggerValues[triggerId] !== undefined
              ? param.triggerValues[triggerId]
              : param.value || '';
        } else if (source === 'innerText') {
          var t1 = elementSelector && element.closest ? element.closest(elementSelector) : element;
          value = (t1 && t1.innerText && t1.innerText.trim()) || '';
        } else if (source === 'value') {
          var t2 = elementSelector && element.closest ? element.closest(elementSelector) : element;
          value = (t2 && t2.value) || '';
        } else if (source === 'data-attribute') {
          var t3 = elementSelector && element.closest ? element.closest(elementSelector) : element;
          value = (t3 && t3.dataset && t3.dataset[paramValue]) || '';
        } else if (source === 'href') {
          var t4 = elementSelector && element.closest ? element.closest(elementSelector) : element;
          value = (t4 && t4.href) || '';
        } else if (source === 'src') {
          var t5 = elementSelector && element.closest ? element.closest(elementSelector) : element;
          value = (t5 && t5.src) || '';
        } else if (source === 'localStorage') {
          // `storageGet` devuelve null si el navegador bloquea el storage: el
          // parámetro queda vacío, pero el evento se sigue enviando.
          var raw1 = storageGet('localStorage', paramValue || storageKey) || '';
          value = this._extractPathFromValue(raw1, paramPath);
        } else if (source === 'sessionStorage') {
          var raw2 = storageGet('sessionStorage', paramValue || storageKey) || '';
          value = this._extractPathFromValue(raw2, paramPath);
        } else if (source === 'cookie') {
          var pairs = getCookieString().split('; ');
          var raw3 = '';
          for (var i = 0; i < pairs.length; i++) {
            if (pairs[i].indexOf(paramValue + '=') === 0) {
              raw3 = pairs[i].slice(String(paramValue).length + 1);
              try {
                raw3 = decodeURIComponent(raw3);
              } catch (e) {}
              break;
            }
          }
          value = this._extractPathFromValue(raw3, paramPath);
        } else if (source === 'index') {
          var siblings =
            element && element.parentElement && element.parentElement.children
              ? Array.prototype.slice.call(element.parentElement.children)
              : [];
          value = siblings.indexOf(element);
        } else if (source === 'parent' || source === 'grandparent' || source === 'ancestor') {
          var target = element;
          var level = source === 'ancestor' ? param.parentLevel || 1 : source === 'grandparent' ? 2 : 1;
          for (var i2 = 0; i2 < level; i2++) target = target && target.parentElement;
          value = (target && target.innerText && target.innerText.trim()) || '';
        } else if (source === 'pageUrl') {
          value = global.location.href;
        } else if (source === 'pagePath') {
          value = currentPath();
        } else if (source === 'pageHostname') {
          value = global.location.hostname;
        } else if (source === 'urlParam') {
          var query = global.location.search.replace(/^\?/, '').split('&');
          for (var q = 0; q < query.length; q++) {
            var pair = query[q].split('=');
            if (pair[0] !== String(paramValue)) continue;
            try {
              value = decodeURIComponent((pair.slice(1).join('=') || '').replace(/\+/g, ' '));
            } catch (e) {
              value = pair.slice(1).join('=');
            }
            break;
          }
        } else if (source === 'pathSegment') {
          var segments = currentPath()
            .split('/')
            .filter(function (part) {
              return part !== '';
            });
          var position = parseInt(paramValue, 10) || 0;
          value = segments[position < 0 ? segments.length + position : position] || '';
        } else if (source === 'storageChangeDelta') {
          value = this._lastStorageChange ? this._lastStorageChange.delta : '';
        } else if (source === 'storagePreviousValue') {
          value = this._lastStorageChange ? this._lastStorageChange.previous : '';
        } else if (source === 'generatedId') {
          value = String(paramValue || '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        } else if (source === 'remembered') {
          value = this._memoryGet(paramValue);
        } else if (source === 'timestamp') {
          value = now();
        } else if (source === 'flowElapsedMs') {
          value = this._activeRun ? now() - this._activeRun.t : '';
        } else if (source === 'computed') {
          value = this._compute(param, element, triggerId);
        } else if (source === 'attribute') {
          var t6 = elementSelector && element.closest ? element.closest(elementSelector) : element;
          value = (t6 && t6.getAttribute && t6.getAttribute(paramValue)) || '';
        } else if (source === 'selectedText') {
          var t7 = elementSelector && element.closest ? element.closest(elementSelector) : element;
          var option = t7 && t7.options && t7.selectedIndex >= 0 ? t7.options[t7.selectedIndex] : null;
          value = option ? (option.text || '').replace(/^\s+|\s+$/g, '') : '';
        } else if (source === 'checked') {
          var t8 = elementSelector && element.closest ? element.closest(elementSelector) : element;
          value = t8 && typeof t8.checked === 'boolean' ? String(t8.checked) : '';
        } else if (source === 'pageTitle') {
          value = document.title || '';
        } else if (source === 'referrer') {
          value = document.referrer || '';
        } else if (source === 'viewportWidth') {
          value = global.innerWidth || '';
        } else if (source === 'meta') {
          var metas = document.getElementsByTagName('meta');
          for (var m = 0; m < metas.length; m++) {
            if (metas[m].getAttribute('name') === paramValue || metas[m].getAttribute('property') === paramValue) {
              value = metas[m].getAttribute('content') || '';
              break;
            }
          }
        } else if (source === 'windowVariable') {
          // Solo recorre propiedades: nunca llama a una función del sitio.
          var node = global;
          var steps = String(paramValue || '').split('.');
          for (var w = 0; w < steps.length && node !== null && node !== undefined; w++) {
            node = typeof node === 'function' ? undefined : node[steps[w]];
          }
          value =
            node === null || node === undefined || typeof node === 'object' || typeof node === 'function' ? '' : node;
        } else if (source === 'dataLayer') {
          var layer = global.dataLayer;
          for (var d = layer && layer.length ? layer.length - 1 : -1; d >= 0; d--) {
            var entry = layer[d];
            if (!entry || typeof entry !== 'object' || (param.dataLayerEvent && entry.event !== param.dataLayerEvent))
              continue;
            var inLayer = this._extractPathFromValue(entry, paramValue);
            if (!isEmpty(inLayer) && typeof inLayer !== 'object') {
              value = inLayer;
              break;
            }
          }
        } else if (source === 'count') {
          try {
            value = document.querySelectorAll(paramValue).length;
          } catch (err) {
            value = '';
          }
        } else if (source === 'labelValue') {
          value = this._valueByLabel(param.targetSelector, paramValue);
        } else if (source === 'postMessageData') {
          value = this._extractPathFromValue(this._lastPostMessageData, paramValue, true);
        } else if (source === 'httpResponseData') {
          var httpData1 = this._getHTTPData(filter);
          value = this._extractPathFromValue(httpData1 && httpData1.responseBody, paramValue, true);
        } else if (source === 'httpRequestPayload') {
          var httpData2 = this._getHTTPData(filter);
          value = this._readPayload(httpData2 && httpData2.requestPayload, paramValue);
        }

        return value;
      },

      /** Cuenta simple entre datos: `add`, `subtract`, `multiply`, `divide`, `min`, `max` o `concat`. */
      _compute: function (param, element, triggerId) {
        var operands = param.operands || [];
        var values = [];
        for (var i = 0; i < operands.length; i++) values.push(this._resolve(operands[i], element, triggerId));
        if (param.operation === 'concat') {
          var parts = [];
          for (var j = 0; j < values.length; j++) {
            if (!isEmpty(values[j])) parts.push(String(values[j]));
          }
          return parts.join(param.separator === undefined ? ' ' : param.separator);
        }
        var result = this._toAmount(values[0]);
        for (var k = 1; k < values.length; k++) {
          var next = this._toAmount(values[k]);
          if (param.operation === 'add') result += next;
          else if (param.operation === 'subtract') result -= next;
          else if (param.operation === 'multiply') result *= next;
          else if (param.operation === 'divide') result = next === 0 ? NaN : result / next;
          else if (param.operation === 'min') result = Math.min(result, next);
          else if (param.operation === 'max') result = Math.max(result, next);
        }
        return isNaN(result) || !isFinite(result) ? '' : Math.round(result * 100) / 100;
      },

      /** El valor que acompaña a un rótulo: el elemento que le sigue, o el resto del texto de su contenedor. */
      _valueByLabel: function (rootSelector, label) {
        var root;
        try {
          root = rootSelector ? document.querySelector(rootSelector) : document.body;
        } catch (err) {
          root = null;
        }
        if (!root || isEmpty(label)) return '';
        var wanted = this._normalize(String(label));
        var all = root.getElementsByTagName('*');
        for (var i = 0; i < all.length && i < 5000; i++) {
          var el = all[i];
          if (el.children.length > 0 || this._normalize(el.textContent || '') !== wanted) continue;
          var next = el.nextElementSibling;
          if (next) return (next.innerText || next.textContent || '').replace(/^\s+|\s+$/g, '');
          var parent = el.parentElement;
          return parent ? (parent.textContent || '').replace(el.textContent || '', '').replace(/^\s+|\s+$/g, '') : '';
        }
        return '';
      },

      /**
       * Determina si algún parámetro del evento necesita que el DOM ya esté
       * renderizado (texto, atributos, elementos) para extraerse bien. La usa
       * `_setupPageView` para decidir entre `DOMContentLoaded` (rápido, sin
       * esperar imágenes/subrecursos) y `load` (necesario si se va a leer
       * contenido del `<body>`).
       */
      _needsRenderedDom: function (parameters) {
        if (!parameters || !parameters.length) return false;
        var domSources = {
          innerText: true,
          value: true,
          'data-attribute': true,
          href: true,
          src: true,
          parent: true,
          grandparent: true,
          ancestor: true,
        };
        for (var i = 0; i < parameters.length; i++) {
          if (domSources[parameters[i].source]) return true;
        }
        return false;
      },

      /** Extrae todos los parámetros a un objeto payload. Soporta mapeo a arrays: 'items[].price' → { items: [{ price }] }. */
      _extractParams: function (element, parameters, triggerId) {
        var self = this;
        var payload = {};
        for (var i = 0; i < parameters.length; i++) {
          var param = parameters[i];
          try {
            var key = param.key || param.name;
            var value = self._extractSingleParam(element, param, triggerId);

            var match = key.match(/^([a-zA-Z0-9_]+)\[\]\.(.+)$/);
            if (match) {
              var arrName = match[1];
              var propName = match[2];
              if (!payload[arrName]) payload[arrName] = [{}];
              payload[arrName][0][propName] = value;
            } else {
              payload[key] = value;
            }
          } catch (e) {
            if (self._debug) console.warn('Tracker Param Error:', param.key, e);
          }
        }
        return payload;
      },

      // ═══════════════════════════════════════════════════════════════
      // FILTROS
      // ═══════════════════════════════════════════════════════════════

      _checkPageFilter: function (filter) {
        var path = currentPath();
        for (var i = 0; i < filter.paths.length; i++) {
          var p = filter.paths[i];
          if (filter.matchType === 'contains' && path.indexOf(p) !== -1) return true;
          if (filter.matchType === 'exact' && path === p) return true;
          if (filter.matchType === 'regex' && new RegExp(p).test(path)) return true;
          if (!filter.matchType) return true;
        }
        return false;
      },

      _checkSectionFilter: function (filter, element) {
        for (var i = 0; i < filter.selectors.length; i++) {
          if (element.closest && element.closest(filter.selectors[i])) return true;
        }
        return false;
      },

      // ═══════════════════════════════════════════════════════════════
      // DEDUPLICACIÓN PERSISTENTE (memoria / localStorage / sessionStorage)
      // ═══════════════════════════════════════════════════════════════

      _isDuplicate: function (config) {
        var dc = config.duplicateConfig;
        if (!dc || !dc.enabled || !dc.timeout) return false;

        var scopeSuffix = dc.scope === 'page' ? '_' + currentPath() : '';
        var key = 'tracker_dedup_' + config.id + scopeSuffix;
        var now = Date.now();
        var lastFired = 0;

        // Con persistencia en storage, si el navegador lo bloquea (o la cuota
        // está llena) la lectura vuelve vacía: ahí cae al registro en memoria
        // de esta página, que es el que se escribe cuando el setItem falla.
        var persisted = 0;
        if (dc.persistence === 'localStorage') {
          persisted = parseInt(storageGet('localStorage', key) || '0', 10) || 0;
        } else if (dc.persistence === 'sessionStorage') {
          persisted = parseInt(storageGet('sessionStorage', key) || '0', 10) || 0;
        }
        lastFired = persisted || this._dedupMap[key] || 0;

        if (now - lastFired < dc.timeout) return true;

        if (dc.persistence === 'localStorage') {
          // Si el storage está bloqueado o lleno, la dedup sigue funcionando
          // en memoria durante esta página. Antes, un throw acá abortaba el
          // evento entero: nunca llegaba al dataLayer.
          if (!storageSet('localStorage', key, String(now))) this._dedupMap[key] = now;
        } else if (dc.persistence === 'sessionStorage') {
          if (!storageSet('sessionStorage', key, String(now))) this._dedupMap[key] = now;
        } else {
          this._dedupMap[key] = now;
        }

        return false;
      },

      // ═══════════════════════════════════════════════════════════════
      // STORAGE
      // ═══════════════════════════════════════════════════════════════

      _saveStorage: function (storageConfigs, payload) {
        if (!storageConfigs || !storageConfigs.length) return;
        for (var i = 0; i < storageConfigs.length; i++) {
          var cfg = storageConfigs[i];
          var values = [];
          for (var j = 0; j < cfg.parameterIds.length; j++) {
            values.push(payload[cfg.parameterIds[j]] !== undefined ? payload[cfg.parameterIds[j]] : '');
          }
          var joined = values.join('|');

          if (cfg.storageType === 'cookie') {
            setCookie(cfg.key + '=' + joined + ';path=/');
          } else {
            storageSet(cfg.storageType, cfg.key, joined);
          }
        }
      },

      _deleteStorageOnComplete: function (deleteStorageConfigs) {
        var cleanup = function () {
          for (var i = 0; i < deleteStorageConfigs.length; i++) {
            var cfg = deleteStorageConfigs[i];
            if (cfg.storageType === 'cookie') {
              setCookie(cfg.key + '=;path=/;expires=Thu, 01 Jan 1970 00:00:00 GMT');
              continue;
            }
            storageRemove(cfg.storageType, cfg.key);
          }
          document.removeEventListener('pointerdown', cleanup);
        };
        document.addEventListener('pointerdown', cleanup);
      },

      _deleteStorageItems: function (deleteStorageConfigs) {
        for (var i = 0; i < deleteStorageConfigs.length; i++) {
          var cfg = deleteStorageConfigs[i];
          if (cfg.storageType === 'cookie') {
            setCookie(cfg.key + '=;path=/;expires=Thu, 01 Jan 1970 00:00:00 GMT');
            continue;
          }
          storageRemove(cfg.storageType, cfg.key);
        }
      },
    };

    // El engine pasa a ocupar el global, así que hay que reexponer la API
    // pública del despacho: `track`/`ecommerce` viven en `_dispatcher`, no en
    // el engine, y sin esto `window.tracker.track(...)` desaparece para
    // siempre apenas arranca el SDK (bug real: el contrato documentado en
    // sdk/README.md deja de existir a partir del arranque). Delegan en la
    // misma referencia interna que ya usan los triggers del motor.
    engine.track = function (name, eventData) {
      engine._dispatcher.track(name, eventData);
    };
    engine.ecommerce = function (name, eventData, ecommerceData) {
      engine._dispatcher.ecommerce(name, eventData, ecommerceData);
    };

    // El global pasa a ser el engine, pero además queda expuesta la referencia
    // con nombre propio: el objeto de despacho (al que puede estar apuntando
    // una referencia guardada por el sitio, `var t = window.tracker`) la usa
    // para delegar en el engine real en vez de encolar a ciegas.
    global.__trackingSdkEngineRef = engine;
    global.tracker = engine;
    engine.init();
    processTrackerQueue(engine);

    // Única línea de "activado". Va acá y no en `tracker.ready` (que se
    // pushea al evaluar el despacho, ANTES de que exista el engine): recién
    // con `engine.init()` hecho `registerEvent`, los listeners de click y la
    // intercepción de red están realmente en pie.
    try {
      console.log(
        '[tracking-sdk] activado v' +
          global.__trackingSdkVersion +
          ' (readyState=' +
          document.readyState +
          ', body=' +
          (document.body ? 'si' : 'no') +
          ')'
      );
    } catch (e) {}

    setTimeout(announceNewVersion, NEWS_DELAY_MS);
  }

  /** Las señales que usa gtm.js para reconocer su vista previa: parámetro, cookie, extensión y procedencia. */
  function isGtmPreview() {
    return (
      /[?&]gtm_debug=[^&]/.test(location.search) ||
      /(^|; )__TAG_ASSISTANT=[^;]/.test(document.cookie) ||
      !!document.documentElement.getAttribute('data-tag-assistant-present') ||
      /^https:\/\/tagassistant\.google\.com(\/|$)/.test(document.referrer)
    );
  }

  function isNewer(candidate, current) {
    var a = candidate.split('.');
    var b = current.split('.');
    for (var i = 0; i < 3; i++) if (+a[i] !== +b[i]) return +a[i] > +b[i];
    return false;
  }

  /**
   * Avisa a quien prueba el contenedor, nunca a un visitante: fuera de la vista previa no hay
   * ningún pedido. Lee solo una lista de versiones y la muestra como texto; no carga código.
   */
  function announceNewVersion() {
    try {
      if (!nativeFetch || !isGtmPreview()) return;
      nativeFetch
        .call(global, NEWS_URL, { credentials: 'omit', referrerPolicy: 'no-referrer' })
        .then(function (res) {
          return res.ok ? res.json() : null;
        })
        .then(function (list) {
          var current = global.__trackingSdkVersion;
          var newest = null;
          var reason = null;
          var versions = (list && list.versions) || [];
          for (var i = 0; i < versions.length; i++) {
            var item = versions[i];
            if (!/^\d+\.\d+\.\d+$/.test(item.version) || !isNewer(item.version, current)) continue;
            if (!newest || isNewer(item.version, newest.version)) newest = item;
            if (item.level === 'recommended' && (!reason || isNewer(item.version, reason.version))) reason = item;
          }
          if (!newest) return;
          console.info(
            '%s',
            '[tracking-sdk] v' +
              current +
              ': hay una versión nueva, la ' +
              newest.version +
              '.\n' +
              (reason ? 'Recomendada: ' : 'Opcional: ') +
              String((reason || newest).note).slice(0, 200) +
              '\n' +
              'Cómo actualizar: ' +
              NEWS_GUIDE
          );
        })
        .catch(function () {});
    } catch (e) {}
  }

  function filterByTiming(deleteStorageConfigs, timing) {
    var result = [];
    if (!deleteStorageConfigs) return result;
    for (var i = 0; i < deleteStorageConfigs.length; i++) {
      if (deleteStorageConfigs[i].timing === timing) result.push(deleteStorageConfigs[i]);
    }
    return result;
  }

  function isEmptyObject(obj) {
    for (var key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) return false;
    }
    return true;
  }

  setup();
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this);
