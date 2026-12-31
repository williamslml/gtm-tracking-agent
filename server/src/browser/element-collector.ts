/**
 * Lectura de los elementos de una página para `browser_find_element`. Las dos funciones corren DENTRO del
 * navegador: `collectElements` lee todo en una pasada, así una página que se redibuja no la deja a medias, y
 * `describeElements` arma los selectores solo de los elegidos, que es lo costoso.
 *
 * Se serializan con `.toString()`: no pueden usar nada de fuera. Por eso los globals `__gtmAgentElements` y
 * `__gtmAgentFinder` (ver finder-injection.ts) van escritos como literales, y los tipos DOM son mínimos.
 */
import type { CollectedElement, ElementDescription } from './types.js';

interface El {
  id: string;
  tagName: string;
  className: unknown;
  textContent: string | null;
  innerText?: string;
  value?: string;
  attributes: ArrayLike<{ name: string; value: string }>;
  classList: ArrayLike<string>;
  labels?: ArrayLike<El> | null;
  shadowRoot?: Root | null;
  parentElement: El | null;
  children: ArrayLike<El>;
  getAttribute(name: string): string | null;
  getRootNode(): { host?: El };
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
  closest(selector: string): El | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
}
interface Root {
  querySelectorAll(selector: string): ArrayLike<El>;
}
interface PageScope {
  document: Root & {
    title: string;
    documentElement: { scrollHeight: number };
    body: El;
    getElementById(id: string): El | null;
  };
  innerWidth: number;
  innerHeight: number;
  getComputedStyle(el: El): { visibility: string };
  CSS: { escape(value: string): string };
  __gtmAgentElements?: El[];
  __gtmAgentFinder?: (el: El, options: Record<string, unknown>) => string;
}

function collectElements(): {
  elements: CollectedElement[];
  notice: string;
  viewport: { width: number; height: number; pageHeight: number };
} {
  const scope = globalThis as unknown as PageScope;
  const CANDIDATES =
    'a, button, select, textarea, summary, form, input:not([type="hidden"]), [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [onclick]';
  const MAX_ELEMENTS = 2_000;
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

  function kindOf(el: El): CollectedElement['kind'] {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    const role = el.getAttribute('role') ?? '';
    if (tag === 'form') return 'form';
    if (tag === 'select' || (role === 'combobox' && tag !== 'input' && tag !== 'textarea')) return 'select';
    if (type === 'checkbox' || type === 'radio' || ['checkbox', 'radio', 'switch'].includes(role)) return 'checkbox';
    if (tag === 'textarea') return 'field';
    if (tag === 'input') return ['submit', 'button', 'image', 'reset'].includes(type) ? 'button' : 'field';
    return tag === 'a' || role === 'link' ? 'link' : 'button';
  }

  function nameOf(el: El, kind: CollectedElement['kind']): string {
    const labelledBy = (el.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => (id ? scope.document.getElementById(id)?.textContent : ''));
    const label =
      clean(
        Array.from(el.labels ?? [])
          .map((node) => node.textContent)
          .join(' ')
      ) ||
      clean(labelledBy.join(' ')) ||
      clean(el.getAttribute('aria-label'));
    if (kind === 'form') return label || clean(el.querySelector('legend, h1, h2, h3, h4')?.textContent);
    if (kind === 'button' || kind === 'link') {
      const own = clean(el.innerText ?? el.textContent);
      const image = el.querySelector('img[alt], svg title');
      return (
        own ||
        label ||
        (el.tagName === 'INPUT' ? clean(el.value ?? el.getAttribute('alt')) : '') ||
        clean(el.getAttribute('title')) ||
        clean(image?.getAttribute('alt') ?? image?.textContent)
      );
    }
    return label || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title'));
  }

  function isVisible(el: El): boolean {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && scope.getComputedStyle(el).visibility !== 'hidden';
  }

  // Las de diseño (Tailwind, Bootstrap) no nombran un componente y las generadas cambian en cada publicación.
  const DESIGN =
    /^(flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|container|wrapper|row|cols?|[wh]|[pm][xytblrse]?|text|bg|border|rounded|shadow|font|items|justify|gap|space|min|max|z|top|left|right|bottom|start|end|overflow|opacity|transition|duration|ease|cursor|leading|tracking|divide|ring|size|shrink|grow|group|order|self|content|place|aspect|object|d|align|float|clearfix|active|show|open)(-|$)/;
  // `jCsgpZ` o `x7Hdk`: sin palabras que se puedan leer.
  const isReadable = (name: string) =>
    name
      .split(/[-_]|(?=[A-Z])/)
      .filter(Boolean)
      .every((word) => word.length > 1 && (word.length < 4 || /[aeiouy]/i.test(word)));
  const GENERIC =
    /^(btn|button|link|icon|image|img|title|label|box|content|section|main|item)$|^(btn|button)-(primary|secondary|default|success|danger|warning|info|light|dark|link|outline.*|lg|sm|xs|large|small|block)$/i;
  const isNamed = (name: string) =>
    isReadable(name) &&
    !GENERIC.test(name) &&
    /^[a-z][a-z0-9_-]{2,}$/i.test(name) &&
    !DESIGN.test(name) &&
    !/\d{3,}|^(css|sc|jss|svelte|ng|v)-/.test(name) &&
    !/__?[a-z0-9]*\d[a-z0-9]*$/i.test(name);
  const classCount = new Map<string, number>();
  const countOf = (selector: string) => {
    if (!classCount.has(selector)) classCount.set(selector, scope.document.querySelectorAll(selector).length);
    return classCount.get(selector)!;
  };

  function componentsOf(el: El): CollectedElement['components'] {
    const found: CollectedElement['components'] = [];
    const tag = el.tagName.toLowerCase();
    const own = Array.from(el.classList).filter(isNamed);
    for (const name of own) {
      const selector = `${tag}.${scope.CSS.escape(name)}`;
      if (countOf(selector) > 1) found.push({ name, selector, instances: countOf(selector) });
    }
    for (const attribute of ['data-testid', 'data-test', 'data-action', 'aria-label', 'title', 'name']) {
      const value = el.getAttribute(attribute);
      if (!value || value.length > 60) continue;
      // Un salto de línea dentro de una cadena CSS la invalida.
      const quoted = value.replace(/["\\]/g, '\\$&').replace(/[\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `);
      const selector = `${tag}[${attribute}="${quoted}"]`;
      if (countOf(selector) > 1) found.push({ name: value, selector, instances: countOf(selector) });
    }
    let ancestor = el.parentElement;
    for (let depth = 0; ancestor && ancestor !== scope.document.body && depth < 8; depth += 1) {
      for (const name of Array.from(ancestor.classList).filter(isNamed)) {
        const container = `.${scope.CSS.escape(name)}`;
        if (countOf(container) < 2) continue;
        // La forma más corta que, dentro del componente, señale solo este elemento.
        const steps = [tag, ...own.map((item) => `${tag}.${scope.CSS.escape(item)}`)];
        const step = steps.find((item) => ancestor!.querySelectorAll(item).length === 1) ?? steps.at(-1)!;
        const selector = `${container} ${step}`;
        found.push({ name, selector, instances: countOf(selector) });
      }
      ancestor = ancestor.parentElement;
    }
    for (const landmark of ['nav', 'header', 'footer']) {
      if (el.closest(landmark))
        found.push({ name: landmark, selector: `${landmark} ${tag}`, instances: countOf(`${landmark} ${tag}`) });
    }
    return found;
  }

  // `<a><button>Comprar</button></a>` es un solo elemento para la persona: queda el de afuera.
  const isInsideTwin = (el: El) => {
    const outer = el.parentElement?.closest('a, button, [role="button"], [role="link"]');
    return Boolean(outer) && clean(outer!.textContent) === clean(el.textContent);
  };

  const nodes: El[] = [];
  const visit = (root: Root) => {
    for (const el of Array.from(root.querySelectorAll(CANDIDATES)))
      if (nodes.length < MAX_ELEMENTS && isVisible(el) && !isInsideTwin(el)) nodes.push(el);
    for (const el of Array.from(root.querySelectorAll('*'))) if (el.shadowRoot) visit(el.shadowRoot);
  };
  visit(scope.document);
  scope.__gtmAgentElements = nodes;

  const hosts = new Map<El, number>();
  const hostOf = (el: El) => el.getRootNode().host;
  for (const el of nodes) {
    const host = hostOf(el);
    if (host) hosts.set(host, (hosts.get(host) ?? 0) + 1);
  }
  // Un componente dentro de otro: el selector sube hasta el de afuera, que casi siempre tiene más elementos.
  const isInsideSharedHost = (el: El) => {
    const host = hostOf(el);
    return host !== undefined && ((hosts.get(host) ?? 0) > 1 || hostOf(host) !== undefined);
  };

  return {
    // Con pocos elementos puede ser una página de verificación y no la del sitio.
    notice: nodes.length < 10 ? clean(`${scope.document.title} ${scope.document.body.innerText ?? ''}`) : '',
    viewport: {
      width: scope.innerWidth,
      height: scope.innerHeight,
      pageHeight: scope.document.documentElement.scrollHeight,
    },
    elements: nodes.map((el, index) => {
      const kind = kindOf(el);
      const { x, y, width, height } = el.getBoundingClientRect();
      const hints = [
        'id',
        'name',
        'placeholder',
        'type',
        'title',
        'aria-label',
        'autocomplete',
        'data-test',
        'data-testid',
      ].map((attr) => el.getAttribute(attr) ?? '');
      return {
        index,
        kind,
        tagName: el.tagName.toLowerCase(),
        visibleText: nameOf(el, kind),
        hints: clean([...hints, ...Array.from(el.classList).filter(isNamed)].join(' ')),
        boundingBox: { x, y, width, height },
        landmark: el.closest('footer, [role="contentinfo"]')
          ? 'footer'
          : el.closest('header, nav, [role="banner"], [role="navigation"]')
            ? 'header'
            : null,
        components: componentsOf(el),
        isInsideSharedHost: isInsideSharedHost(el),
      };
    }),
  };
}

function describeElements(indexes: number[]): ElementDescription[] {
  const scope = globalThis as unknown as PageScope;
  const escape = (value: string) => scope.CSS.escape(value);
  const quote = (value: string) =>
    `"${value.replace(/["\\]/g, '\\$&').replace(/[\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;
  const isGenerated = (value: string) =>
    /\d{4,}|[0-9a-f]{8,}|[:«»]|^(radix|headlessui|ember|mui|react|yui|ext)\b/i.test(value);
  const FRAMEWORK_DATA =
    /^data-(v-|react|radix|headlessui|astro|bs-|state|slot|orientation|toggle|target|dismiss|sentry|tsd|tracker|index|gtm-agent|aos|wf|framer|styled)/;

  /** De más a menos estable: ID, atributo propio, atributos con significado y destino del enlace. */
  function stableSteps(node: El): string[] {
    const tag = node.tagName.toLowerCase();
    const steps: string[] = [];
    if (node.id && !isGenerated(node.id)) steps.push(`#${escape(node.id)}`);
    for (const { name, value } of Array.from(node.attributes)) {
      if (name.startsWith('data-') && value && value.length < 60 && !FRAMEWORK_DATA.test(name) && !/^[[{]/.test(value))
        steps.push(`[${escape(name)}=${quote(value)}]`);
    }
    for (const name of ['name', 'aria-label', 'placeholder', 'title', 'action', 'href', 'alt']) {
      const value = node.getAttribute(name);
      if (
        !value ||
        value.length > 150 ||
        /;|[0-9a-f]{16,}/i.test(value) ||
        (name === 'href' && /^(#$|javascript:)/i.test(value))
      )
        continue;
      steps.push(`${tag}[${name}=${quote(value)}]`);
    }
    const type = node.getAttribute('type');
    if (type) steps.push(`${tag}[type=${quote(type)}]`);
    if (['form', 'select', 'textarea', 'h1', 'main'].includes(tag)) steps.push(tag);
    return steps;
  }

  const isUnique = (selector: string, node: El) => {
    const found = scope.document.querySelectorAll(selector);
    return found.length === 1 && found[0] === node;
  };

  function selectorOf(node: El): string {
    const steps = stableSteps(node);
    const direct = steps.find((step) => isUnique(step, node));
    if (direct) return direct;
    for (
      let ancestor = node.parentElement;
      ancestor && ancestor !== scope.document.body;
      ancestor = ancestor.parentElement
    ) {
      const tag = ancestor.tagName.toLowerCase();
      const scopes = stableSteps(ancestor).filter((step) => isUnique(step, ancestor!));
      if (['header', 'footer', 'nav', 'main', 'aside'].includes(tag) && isUnique(tag, ancestor)) scopes.push(tag);
      for (const outer of scopes) {
        for (const step of [...steps, node.tagName.toLowerCase()])
          if (isUnique(`${outer} ${step}`, node)) return `${outer} ${step}`;
      }
    }
    if (scope.__gtmAgentFinder) {
      try {
        return scope.__gtmAgentFinder(node, { timeoutMs: 500, idName: (name: string) => !isGenerated(name) });
      } catch {
        // Sigue con la ruta completa.
      }
    }
    const path: string[] = [];
    for (let current: El | null = node; current; current = current.parentElement) {
      const parent: El | null = current.parentElement;
      const tag = current.tagName.toLowerCase();
      const siblings = parent ? Array.from(parent.children).filter((child) => child.tagName === current!.tagName) : [];
      path.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(current) + 1})` : tag);
    }
    return path.join(' > ');
  }

  /** Nunca HTML crudo: pocos nodos y texto recortado. */
  function describeChild(node: El): string {
    const tag = node.tagName.toLowerCase();
    const mark = node.id ? `#${node.id}` : node.classList.length > 0 ? `.${node.classList[0]}` : '';
    const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return `${tag}${mark}${text ? ` "${text}"` : ''}`;
  }

  function sectionOf(node: El): ElementDescription['section'] {
    let block = node.parentElement;
    // Un contenedor con un solo hijo es envoltura: no dice nada de la sección.
    while (block && block !== scope.document.body && block.children.length < 2) block = block.parentElement;
    if (!block || block === scope.document.body) return null;
    const children = Array.from(block.children);
    const rest = children.length > 10 ? `, +${children.length - 10} más` : '';
    const heading = (
      block.closest('section, article, header, footer, nav, form, aside, dialog, [role="dialog"]') ?? block
    ).querySelector('h1, h2, h3, h4, legend');
    const title = (heading?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const name =
      block.tagName.toLowerCase() +
      (block.id ? `#${block.id}` : block.classList.length > 0 ? `.${block.classList[0]}` : '');
    return {
      selector: selectorOf(block),
      description: `${name}${title ? ` «${title}»` : ''} → [${children.slice(0, 10).map(describeChild).join(', ')}${rest}]`,
    };
  }

  return indexes.map((index) => {
    const element = scope.__gtmAgentElements![index]!;
    let node = element;
    // Un selector no entra en un componente web: se usa el componente entero, y se avisa.
    for (let host = node.getRootNode().host; host; host = node.getRootNode().host) node = host;
    const selector = selectorOf(node);
    if (node === element) return { selector, section: sectionOf(node) };
    return {
      selector,
      section: {
        selector,
        description: `Está dentro del componente web <${node.tagName.toLowerCase()}>: este selector toma el componente entero, no solo el elemento.`,
      },
    };
  });
}

/**
 * esbuild y `tsx` envuelven las funciones con nombre en `__name(...)`, que en la página no existe: se define
 * una identidad en el mismo texto que se evalúa.
 */
const inPage = (fn: (...args: never[]) => unknown, argument = '') =>
  `(() => { const __name = (fn) => fn; return (${fn.toString()})(${argument}); })()`;

export const COLLECT_ELEMENTS = inPage(collectElements);
export const describeElementsSource = (indexes: readonly number[]) => inPage(describeElements, JSON.stringify(indexes));
export type CollectedPage = ReturnType<typeof collectElements>;
