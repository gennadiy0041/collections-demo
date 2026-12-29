// Маленький помощник для разметки. Текст всегда вставляется как текст, не как HTML.
export function h(tag, props = {}, ...children) {
  const svg = ['svg', 'g', 'rect', 'line', 'text', 'title', 'circle'].includes(tag);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  if (props?.value !== undefined && tag === 'select') el.value = props.value;
  return el;
}
