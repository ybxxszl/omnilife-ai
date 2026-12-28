/**
 * 品牌标记：轨道圆环 + 行星点（“Omni” 的视觉隐喻）。
 * 颜色继承自 currentColor / CSS 变量，服务端渲染友好，无客户端依赖。
 */
export function BrandMark({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <span
      className={className ? `brand-mark ${className}` : 'brand-mark'}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" fill="none">
        <circle cx="11" cy="13" r="7" stroke="currentColor" strokeWidth="1.7" />
        <circle cx="18.5" cy="5.5" r="2.2" fill="currentColor" />
      </svg>
    </span>
  );
}
