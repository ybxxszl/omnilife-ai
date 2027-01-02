/** 后端或网络临时故障提示页：与「登录失效」区分，不引导用户重新登录。 */
import { SERVICE_DOWN_TEXT } from '@/lib/messages';

export function ServiceUnavailable() {
  return (
    <main className="service-error" role="alert">
      <p className="overline">OmniLife AI — Service</p>
      <h1>服务暂时不可用</h1>
      <p className="sub">{SERVICE_DOWN_TEXT}</p>
      <a className="btn btn--ghost" href="/">
        重新加载
      </a>
    </main>
  );
}
