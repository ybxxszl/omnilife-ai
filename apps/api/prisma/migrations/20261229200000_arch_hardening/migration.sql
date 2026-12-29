-- CR-20261229-arch-hardening（D-039）：生成锁与登录节流改为数据库级，支持多实例共享数据库

-- AlterTable：会话进行中的生成锁（空表示空闲）
ALTER TABLE "Conversation" ADD COLUMN "generatingAt" TIMESTAMP(3);

-- CreateTable：登录失败节流（按来源 IP 一行，固定窗口计数 + 并发预占）
CREATE TABLE "LoginThrottle" (
    "source" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "inFlight" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LoginThrottle_pkey" PRIMARY KEY ("source")
);

-- CreateIndex
CREATE INDEX "LoginThrottle_windowStart_idx" ON "LoginThrottle"("windowStart");
