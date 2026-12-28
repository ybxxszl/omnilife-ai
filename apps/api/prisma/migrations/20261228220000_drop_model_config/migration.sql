-- 模型服务配置改用环境变量（D-031 / CR-20261228-model-env-drawer）：删除 ModelConfig 表
-- 会话与消息数据不受影响；旧表中的模型配置不会迁移，请升级前抄录到 apps/api/.env
DROP TABLE IF EXISTS "ModelConfig";
