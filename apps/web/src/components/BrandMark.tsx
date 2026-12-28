/**
 * 品牌标记：夜读主题的圆形字标（O）。
 * 颜色继承自主题令牌，服务端渲染友好，无客户端依赖。
 */
export function BrandMark({ size = 26, className }: { size?: number; className?: string }) {
  return (
    <span
      className={className ? `mark ${className}` : 'mark'}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.48) }}
      aria-hidden="true"
    >
      O
    </span>
  );
}
