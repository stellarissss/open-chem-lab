/**
 * LabThumb.tsx — 组件缩略图的承载件。
 *
 * 用 iframe + srcdoc 而不是 `dangerouslySetInnerHTML`：组件的液面/刻度/固体堆
 * 由内联脚本按 `data-props` 画出，innerHTML 注入不会执行脚本；iframe 同时隔离
 * 组件自带的 `.cmp` 样式，避免污染主界面。sandbox 只给 allow-scripts，
 * 不给 same-origin——组件拿不到宿主的 DOM、cookie 与存储。
 */
export default function LabThumb({ doc, title }: { doc: string; title: string }) {
  return (
    <iframe
      className="lab-thumb"
      srcDoc={doc}
      sandbox="allow-scripts"
      title={title}
      loading="lazy"
      scrolling="no"
      tabIndex={-1}
      aria-hidden="true"
    />
  );
}
