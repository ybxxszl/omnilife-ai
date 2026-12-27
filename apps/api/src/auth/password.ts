import { Algorithm, hash, verify } from '@node-rs/argon2';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(passwordHash: string, password: string): Promise<boolean>;
}

// OWASP 推荐参数：argon2id, m=19 MiB, t=2, p=1（决策 D-014，固定单一算法，不做运行时降级）
const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

export function createPasswordHasher(): PasswordHasher {
  return {
    async hash(password: string): Promise<string> {
      return hash(password, ARGON2_OPTIONS);
    },
    async verify(passwordHash: string, password: string): Promise<boolean> {
      try {
        return await verify(passwordHash, password, ARGON2_OPTIONS);
      } catch {
        return false;
      }
    },
  };
}
