import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'omnilife:isPublic';

/** 标记公开路由（默认拒绝，只有显式标记的路由不要求登录，D-016）。 */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);
