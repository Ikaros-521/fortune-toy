/**
 * A minimal element builder: `h('button', { class: 'btn', onclick: fn }, 'text')`. Enough to write
 * screens as functions of state without a framework. Children are only ever text or nodes — there
 * is deliberately no `html` property, so nothing can inject markup.
 */

export type Child = Node | string | number | false | null | undefined;

type Props = Record<string, unknown>;

function append(parent: ParentNode, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) parent.append(child);
    else parent.append(document.createTextNode(String(child)));
  }
}

/** DOM properties set directly rather than as attributes; everything else becomes an attribute. */
const PROPERTIES = new Set([
  'disabled',
  'hidden',
  'value',
  'title',
  'alt',
  'src',
  'href',
  'type',
  'inputMode',
]);

export function h(tag: string, props?: Props | null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') el.className = String(value);
      else if (key === 'style' && typeof value === 'object')
        Object.assign(el.style, value as Record<string, string>);
      else if (key === 'text') el.textContent = String(value);
      else if (key.startsWith('on') && typeof value === 'function')
        el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      else if (PROPERTIES.has(key) && key in el) (el as unknown as Record<string, unknown>)[key] = value;
      else el.setAttribute(key, String(value));
    }
  }
  append(el, children);
  return el;
}

export function fragment(...children: Child[]): DocumentFragment {
  const out = document.createDocumentFragment();
  append(out, children);
  return out;
}

/** Calls `fn` once and returns its result; `null` children are skipped. */
export function join(children: Child[], separator: Child): Child[] {
  const out: Child[] = [];
  children.forEach((child, i) => {
    if (i > 0) out.push(separator);
    out.push(child);
  });
  return out;
}
