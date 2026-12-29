/** 后端或网络临时故障提示页：与「登录失效」区分，不引导用户重新登录。 */
export function ServiceUnavailable() {
  return (
    <main className="service-error" role="alert">
      <p className="overline">OmniLife AI — Service</p>
      <h1>服务暂时不可用</h1>
      <p className="sub">无法连接后端服务，请稍后重试。这不是登录失效，无需重新登录。</p>
      <a className="btn btn--ghost" href="/">
        重新加载
      </a>
    </main>
  );
}
