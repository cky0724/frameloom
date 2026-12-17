import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { and, asc, count, desc, eq, getTableColumns, isNull, or, sql } from "drizzle-orm";
import { mysqlRechargeOrder } from "./schema";
import { int, mysqlSchema, varchar } from "drizzle-orm/mysql-core";
import { mysqlAdmin, mysqlRenderTask, mysqlAutoEpisodeTask, mysqlVideoRecreationTask, mysqlAssetLibrary, mysqlBillingLedger, mysqlEmailCode, mysqlModelRouting, mysqlSettings, mysqlSourceMapping, mysqlUser, mysqlWallet, mysqlWebSession } from "./schema";
import type { AdminDatabase, EmailCodePurpose, EmailCodeRecord, WalletRecord } from "./schema";
import type { DataSource } from "./index";
import { maxWalletMicros, validateWalletAmount, walletBalanceOverflow, walletSettlementExceeded, walletStateConflict } from "./billing";

const informationColumns = mysqlSchema("information_schema").table("COLUMNS", {
  tableSchema: varchar("TABLE_SCHEMA", { length: 64 }).notNull(),
  tableName: varchar("TABLE_NAME", { length: 64 }).notNull(),
  columnName: varchar("COLUMN_NAME", { length: 64 }).notNull(),
  characterMaximumLength: int("CHARACTER_MAXIMUM_LENGTH"),
});
const informationTables = mysqlSchema("information_schema").table("TABLES", {
  tableSchema: varchar("TABLE_SCHEMA", { length: 64 }).notNull(),
  tableName: varchar("TABLE_NAME", { length: 64 }).notNull(),
  engine: varchar("ENGINE", { length: 64 }),
});

export function connectMysql(config: Extract<DataSource, { provider: "mysql" }>["mysql"]): AdminDatabase {
  const client = mysql.createPool({ ...config, connectionLimit: 5, ...(config.ssl ? { ssl: { ...config.ssl, rejectUnauthorized: true } } : {}) });
  const db = drizzle(client);
  let accountColumn: boolean | undefined;
  let initialized = false;
  let billingEngine: Promise<void> | undefined;
  async function columns(tableName = "multiTenantAdmin") {
    return db.select({ columnName: informationColumns.columnName, characterMaximumLength: informationColumns.characterMaximumLength }).from(informationColumns).where(and(
      eq(informationColumns.tableSchema, config.database), eq(informationColumns.tableName, tableName),
    ));
  }
  function errorCode(error: unknown) {
    const failure = error as { code?: string; cause?: { code?: string } };
    return failure.cause?.code ?? failure.code;
  }
  function requireWallet(wallet: WalletRecord | undefined) {
    if (!wallet || !Number.isSafeInteger(wallet.balanceMicros) || !Number.isSafeInteger(wallet.reservedMicros)
      || wallet.balanceMicros < 0 || wallet.balanceMicros > maxWalletMicros || wallet.reservedMicros < 0
      || wallet.reservedMicros > wallet.balanceMicros) walletStateConflict();
    return wallet;
  }
  async function requireBillingEngine() {
    if (billingEngine) return billingEngine;
    const checking = (async () => {
      const tables = await db.select({ engine: informationTables.engine }).from(informationTables).where(and(
        eq(informationTables.tableSchema, config.database),
        sql`${informationTables.tableName} IN (${"multiTenantWallet"}, ${"multiTenantBillingLedger"})`,
      ));
      if (tables.length !== 2 || tables.some(table => table.engine?.toLowerCase() !== "innodb")) {
        throw Object.assign(new Error("钱包数据表尚未初始化或存储引擎不支持事务"), { code: "walletStorageUnavailable", status: 503 });
      }
    })();
    billingEngine = checking;
    try { await checking; }
    catch (error) {
      if (billingEngine === checking) billingEngine = undefined;
      throw error;
    }
  }
  const insufficientWallet = new Error("余额不足");
  return {
    async initializeRenderTasks() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantRenderTask (
        taskId VARCHAR(36) PRIMARY KEY, ownerId VARCHAR(64) NOT NULL, workspaceKey VARCHAR(64) NOT NULL,
        state VARCHAR(16) NOT NULL, record JSON NOT NULL, revision INT NOT NULL, createdAt BIGINT NOT NULL,
        INDEX multiTenantRenderTaskState (state), INDEX multiTenantRenderTaskOwnerWorkspace (ownerId, workspaceKey)
      ) ENGINE=InnoDB`);
    },
    async getRenderTask(taskId) { return (await db.select().from(mysqlRenderTask).where(eq(mysqlRenderTask.taskId, taskId)).limit(1))[0]; },
    async listRenderTasks(query) {
      const conditions = [];
      if (query.ownerId !== undefined) conditions.push(eq(mysqlRenderTask.ownerId, query.ownerId));
      if (query.workspaceKey !== undefined) conditions.push(eq(mysqlRenderTask.workspaceKey, query.workspaceKey));
      if (query.pending) conditions.push(sql`${mysqlRenderTask.state} IN ('queued', 'running', 'cancelling')`);
      return db.select().from(mysqlRenderTask).where(and(...conditions)).orderBy(desc(mysqlRenderTask.createdAt)).limit(query.limit).offset(query.offset ?? 0);
    },
    async writeRenderTask(record, expectedRevision) {
      if (expectedRevision === 0) {
        try { await db.insert(mysqlRenderTask).values(record); return true; }
        catch (error) { if (errorCode(error) === "ER_DUP_ENTRY") return false; throw error; }
      }
      const [result] = await db.update(mysqlRenderTask).set(record).where(and(eq(mysqlRenderTask.taskId, record.taskId), eq(mysqlRenderTask.revision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async initializeAutoEpisodeTasks() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantAutoEpisodeTask (
        taskId VARCHAR(36) PRIMARY KEY, ownerId VARCHAR(64) NOT NULL, workspaceKey VARCHAR(64) NOT NULL,
        state VARCHAR(16) NOT NULL, record JSON NOT NULL, revision INT NOT NULL, createdAt BIGINT NOT NULL,
        INDEX multiTenantAutoEpisodeTaskState (state), INDEX multiTenantAutoEpisodeTaskOwnerWorkspace (ownerId, workspaceKey)
      ) ENGINE=InnoDB`);
    },
    async getAutoEpisodeTask(taskId) { return (await db.select().from(mysqlAutoEpisodeTask).where(eq(mysqlAutoEpisodeTask.taskId, taskId)).limit(1))[0]; },
    async listAutoEpisodeTasks(query) {
      const conditions = [];
      if (query.ownerId !== undefined) conditions.push(eq(mysqlAutoEpisodeTask.ownerId, query.ownerId));
      if (query.workspaceKey !== undefined) conditions.push(eq(mysqlAutoEpisodeTask.workspaceKey, query.workspaceKey));
      if (query.pending) conditions.push(sql`${mysqlAutoEpisodeTask.state} IN ('queued', 'running', 'cancelling')`);
      return db.select().from(mysqlAutoEpisodeTask).where(and(...conditions)).orderBy(desc(mysqlAutoEpisodeTask.createdAt)).limit(query.limit).offset(query.offset ?? 0);
    },
    async writeAutoEpisodeTask(record, expectedRevision) {
      if (expectedRevision === 0) {
        try { await db.insert(mysqlAutoEpisodeTask).values(record); return true; }
        catch (error) { if (errorCode(error) === "ER_DUP_ENTRY") return false; throw error; }
      }
      const [result] = await db.update(mysqlAutoEpisodeTask).set(record).where(and(eq(mysqlAutoEpisodeTask.taskId, record.taskId), eq(mysqlAutoEpisodeTask.revision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async initializeVideoRecreationTasks() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantVideoRecreationTask (
        taskId VARCHAR(36) PRIMARY KEY, ownerId VARCHAR(64) NOT NULL, workspaceKey VARCHAR(64) NOT NULL,
        state VARCHAR(16) NOT NULL, record JSON NOT NULL, revision INT NOT NULL, createdAt BIGINT NOT NULL,
        INDEX multiTenantVideoRecreationTaskState (state), INDEX multiTenantVideoRecreationTaskOwnerWorkspace (ownerId, workspaceKey)
      ) ENGINE=InnoDB`);
    },
    async getVideoRecreationTask(taskId) { return (await db.select().from(mysqlVideoRecreationTask).where(eq(mysqlVideoRecreationTask.taskId, taskId)).limit(1))[0]; },
    async listVideoRecreationTasks(query) {
      const conditions = [];
      if (query.ownerId !== undefined) conditions.push(eq(mysqlVideoRecreationTask.ownerId, query.ownerId));
      if (query.workspaceKey !== undefined) conditions.push(eq(mysqlVideoRecreationTask.workspaceKey, query.workspaceKey));
      if (query.pending) conditions.push(sql`${mysqlVideoRecreationTask.state} IN ('queued', 'running', 'cancelling')`);
      return db.select().from(mysqlVideoRecreationTask).where(and(...conditions)).orderBy(desc(mysqlVideoRecreationTask.createdAt)).limit(query.limit).offset(query.offset ?? 0);
    },
    async writeVideoRecreationTask(record, expectedRevision) {
      if (expectedRevision === 0) {
        try { await db.insert(mysqlVideoRecreationTask).values(record); return true; }
        catch (error) { if (errorCode(error) === "ER_DUP_ENTRY") return false; throw error; }
      }
      const [result] = await db.update(mysqlVideoRecreationTask).set(record).where(and(eq(mysqlVideoRecreationTask.taskId, record.taskId), eq(mysqlVideoRecreationTask.revision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async initializeAssetLibrary() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantAssetLibrary (
        ownerId VARCHAR(64) PRIMARY KEY, entries JSON NOT NULL, revision INT NOT NULL
      ) ENGINE=InnoDB`);
    },
    async getAssetLibrary(ownerId) {
      return (await db.select({ entries: mysqlAssetLibrary.entries, revision: mysqlAssetLibrary.revision })
        .from(mysqlAssetLibrary).where(eq(mysqlAssetLibrary.ownerId, ownerId)).limit(1))[0];
    },
    async writeAssetLibrary(ownerId, entries, expectedRevision) {
      if (expectedRevision === 0) {
        try { await db.insert(mysqlAssetLibrary).values({ ownerId, entries, revision: 1 }); return true; }
        catch (error) { if (errorCode(error) === "ER_DUP_ENTRY") return false; throw error; }
      }
      const [result] = await db.update(mysqlAssetLibrary).set({ entries, revision: expectedRevision + 1 })
        .where(and(eq(mysqlAssetLibrary.ownerId, ownerId), eq(mysqlAssetLibrary.revision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async initializeBilling() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantWallet (
        userId VARCHAR(36) NOT NULL,
        currency ENUM('CNY', 'USD') NOT NULL,
        balanceMicros BIGINT NOT NULL DEFAULT 0,
        reservedMicros BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (userId, currency),
        CHECK (balanceMicros >= 0 AND balanceMicros <= 9007199254740991),
        CHECK (reservedMicros >= 0 AND reservedMicros <= balanceMicros)
      ) ENGINE=InnoDB`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantBillingLedger (
        requestId VARCHAR(36) PRIMARY KEY,
        userId VARCHAR(36) NOT NULL,
        currency ENUM('CNY', 'USD') NOT NULL,
        kind ENUM('credit', 'model') NOT NULL,
        status ENUM('reserved', 'settled', 'released') NOT NULL,
        requestHash VARCHAR(64) NOT NULL,
        reservedMicros BIGINT NOT NULL DEFAULT 0,
        amountMicros BIGINT NOT NULL DEFAULT 0,
        details JSON NOT NULL,
        \`usage\` JSON,
        createdAt BIGINT NOT NULL,
        updatedAt BIGINT NOT NULL,
        INDEX multiTenantBillingLedgerUserCreatedAt (userId, createdAt),
        CHECK (reservedMicros >= 0 AND reservedMicros <= 9007199254740991),
        CHECK (amountMicros >= 0 AND amountMicros <= 9007199254740991)
      ) ENGINE=InnoDB`);
      await requireBillingEngine();
    },
    async getWallets(userId) {
      try {
        const wallets = await db.select().from(mysqlWallet).where(eq(mysqlWallet.userId, userId)).orderBy(asc(mysqlWallet.currency));
        return wallets.map(requireWallet);
      }
      catch (error) {
        if (errorCode(error) === "ER_NO_SUCH_TABLE") return [];
        throw error;
      }
    },
    async getBillingRecord(requestId) {
      try { return (await db.select().from(mysqlBillingLedger).where(eq(mysqlBillingLedger.requestId, requestId)).limit(1))[0]; }
      catch (error) {
        if (errorCode(error) === "ER_NO_SUCH_TABLE") return;
        throw error;
      }
    },
    async listBillingRecords(userId, limit) {
      try {
        return await db.select().from(mysqlBillingLedger).where(eq(mysqlBillingLedger.userId, userId))
          .orderBy(desc(mysqlBillingLedger.createdAt), desc(mysqlBillingLedger.requestId)).limit(limit);
      } catch (error) {
        if (errorCode(error) === "ER_NO_SUCH_TABLE") return [];
        throw error;
      }
    },
    async initializeRechargeOrders() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantRechargeOrder (
        id VARCHAR(32) PRIMARY KEY, userId VARCHAR(36) NOT NULL, creditId VARCHAR(36) NOT NULL UNIQUE,
        merchantId VARCHAR(64) NOT NULL, channel ENUM('alipay', 'wxpay') NOT NULL,
        amountCents INT NOT NULL CHECK (amountCents BETWEEN 1000 AND 20000), tradeNo VARCHAR(64),
        createdAt BIGINT NOT NULL, UNIQUE KEY multiTenantRechargeTrade (merchantId, tradeNo)
      ) ENGINE=InnoDB`);
    },
    async createRechargeOrder(order) { await db.insert(mysqlRechargeOrder).values(order); },
    async getRechargeOrder(id) {
      const [order] = await db.select().from(mysqlRechargeOrder).where(eq(mysqlRechargeOrder.id, id)).limit(1);
      return order;
    },
    async bindRechargeTrade(id, tradeNo) {
      await db.update(mysqlRechargeOrder).set({ tradeNo }).where(and(eq(mysqlRechargeOrder.id, id), isNull(mysqlRechargeOrder.tradeNo)));
    },
    async creditWallet(record) {
      validateWalletAmount(record.amountMicros);
      await requireBillingEngine();
      return db.transaction(async tx => {
        try {
          await tx.insert(mysqlBillingLedger).values({ ...record, kind: "credit", status: "settled", reservedMicros: 0,
            usage: null, updatedAt: record.createdAt });
        } catch (error) {
          if (errorCode(error) === "ER_DUP_ENTRY") return "duplicate" as const;
          throw error;
        }
        // 所有资金事务先锁请求流水，再锁钱包；不能反向持锁等待其他流水。
        await tx.insert(mysqlWallet).values({ userId: record.userId, currency: record.currency, balanceMicros: 0, reservedMicros: 0 })
          .onDuplicateKeyUpdate({ set: { userId: record.userId } });
        const [found] = await tx.select().from(mysqlWallet)
          .where(and(eq(mysqlWallet.userId, record.userId), eq(mysqlWallet.currency, record.currency))).limit(1).for("update");
        const wallet = requireWallet(found);
        if (wallet.balanceMicros > maxWalletMicros - record.amountMicros) walletBalanceOverflow();
        if (record.amountMicros > 0) {
          const [result] = await tx.update(mysqlWallet).set({ balanceMicros: sql`${mysqlWallet.balanceMicros} + ${record.amountMicros}` })
            .where(and(eq(mysqlWallet.userId, record.userId), eq(mysqlWallet.currency, record.currency),
              sql`${mysqlWallet.balanceMicros} <= ${maxWalletMicros - record.amountMicros}`));
          if (result.affectedRows !== 1) walletStateConflict();
        }
        return "created" as const;
      });
    },
    async reserveWallet(record) {
      validateWalletAmount(record.reservedMicros);
      await requireBillingEngine();
      try {
        return await db.transaction(async tx => {
          try {
            await tx.insert(mysqlBillingLedger).values({ ...record, kind: "model", status: "reserved", amountMicros: 0,
              usage: null, updatedAt: record.createdAt });
          } catch (error) {
            if (errorCode(error) === "ER_DUP_ENTRY") return "duplicate" as const;
            throw error;
          }
          await tx.insert(mysqlWallet).values({ userId: record.userId, currency: record.currency, balanceMicros: 0, reservedMicros: 0 })
            .onDuplicateKeyUpdate({ set: { userId: record.userId } });
          const [found] = await tx.select().from(mysqlWallet)
            .where(and(eq(mysqlWallet.userId, record.userId), eq(mysqlWallet.currency, record.currency))).limit(1).for("update");
          const wallet = requireWallet(found);
          // 抛出仅用于事务回滚；余额不足时，新流水与零钱包都不提交。
          if (wallet.balanceMicros - wallet.reservedMicros < record.reservedMicros) throw insufficientWallet;
          if (record.reservedMicros > 0) {
            const [result] = await tx.update(mysqlWallet).set({ reservedMicros: sql`${mysqlWallet.reservedMicros} + ${record.reservedMicros}` })
              .where(and(eq(mysqlWallet.userId, record.userId), eq(mysqlWallet.currency, record.currency),
                sql`${mysqlWallet.balanceMicros} - ${mysqlWallet.reservedMicros} >= ${record.reservedMicros}`));
            if (result.affectedRows !== 1) walletStateConflict();
          }
          return "created" as const;
        });
      } catch (error) {
        if (error === insufficientWallet) return "insufficient";
        throw error;
      }
    },
    async settleWallet(requestId, userId, amountMicros, usage, at) {
      validateWalletAmount(amountMicros);
      await requireBillingEngine();
      return db.transaction(async tx => {
        const [record] = await tx.select().from(mysqlBillingLedger).where(eq(mysqlBillingLedger.requestId, requestId)).limit(1).for("update");
        if (!record || record.userId !== userId || record.kind !== "model" || record.status !== "reserved") return false;
        if (!Number.isSafeInteger(record.reservedMicros) || record.reservedMicros < 0 || record.reservedMicros > maxWalletMicros
          || record.amountMicros !== 0) walletStateConflict();
        if (amountMicros > record.reservedMicros) walletSettlementExceeded();
        const [found] = await tx.select().from(mysqlWallet)
          .where(and(eq(mysqlWallet.userId, userId), eq(mysqlWallet.currency, record.currency))).limit(1).for("update");
        const wallet = requireWallet(found);
        if (wallet.reservedMicros < record.reservedMicros || wallet.balanceMicros < amountMicros) walletStateConflict();
        if (record.reservedMicros > 0 || amountMicros > 0) {
          const [result] = await tx.update(mysqlWallet).set({ balanceMicros: sql`${mysqlWallet.balanceMicros} - ${amountMicros}`,
            reservedMicros: sql`${mysqlWallet.reservedMicros} - ${record.reservedMicros}` })
            .where(and(eq(mysqlWallet.userId, userId), eq(mysqlWallet.currency, record.currency),
              sql`${mysqlWallet.balanceMicros} >= ${amountMicros}`, sql`${mysqlWallet.reservedMicros} >= ${record.reservedMicros}`));
          if (result.affectedRows !== 1) walletStateConflict();
        }
        const [result] = await tx.update(mysqlBillingLedger).set({ status: "settled", amountMicros, usage, updatedAt: at })
          .where(and(eq(mysqlBillingLedger.requestId, requestId), eq(mysqlBillingLedger.userId, userId), eq(mysqlBillingLedger.status, "reserved")));
        if (result.affectedRows !== 1) walletStateConflict();
        return true;
      });
    },
    async releaseWallet(requestId, userId, at, usage) {
      await requireBillingEngine();
      return db.transaction(async tx => {
        const [record] = await tx.select().from(mysqlBillingLedger).where(eq(mysqlBillingLedger.requestId, requestId)).limit(1).for("update");
        if (!record || record.userId !== userId || record.kind !== "model" || record.status !== "reserved") return false;
        if (!Number.isSafeInteger(record.reservedMicros) || record.reservedMicros < 0 || record.reservedMicros > maxWalletMicros
          || record.amountMicros !== 0) walletStateConflict();
        const [found] = await tx.select().from(mysqlWallet)
          .where(and(eq(mysqlWallet.userId, userId), eq(mysqlWallet.currency, record.currency))).limit(1).for("update");
        const wallet = requireWallet(found);
        if (wallet.reservedMicros < record.reservedMicros) walletStateConflict();
        if (record.reservedMicros > 0) {
          const [result] = await tx.update(mysqlWallet).set({ reservedMicros: sql`${mysqlWallet.reservedMicros} - ${record.reservedMicros}` })
            .where(and(eq(mysqlWallet.userId, userId), eq(mysqlWallet.currency, record.currency),
              sql`${mysqlWallet.reservedMicros} >= ${record.reservedMicros}`));
          if (result.affectedRows !== 1) walletStateConflict();
        }
        const [result] = await tx.update(mysqlBillingLedger).set({ status: "released", amountMicros: 0, usage: usage ?? record.usage, updatedAt: at })
          .where(and(eq(mysqlBillingLedger.requestId, requestId), eq(mysqlBillingLedger.userId, userId), eq(mysqlBillingLedger.status, "reserved")));
        if (result.affectedRows !== 1) walletStateConflict();
        return true;
      });
    },
    async initializeSettings() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantSettings (
        id INT PRIMARY KEY,
        registrationEnabled BOOLEAN NOT NULL DEFAULT TRUE
      )`);
      await db.insert(mysqlSettings).values({ id: 1, registrationEnabled: true }).onDuplicateKeyUpdate({ set: { id: 1 } });
    },
    async getRegistrationEnabled() {
      try {
        const [settings] = await db.select({ enabled: mysqlSettings.registrationEnabled }).from(mysqlSettings).where(eq(mysqlSettings.id, 1)).limit(1);
        return settings?.enabled ?? true;
      } catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        if ((failure.cause?.code ?? failure.code) === "ER_NO_SUCH_TABLE") return true;
        throw error;
      }
    },
    async setRegistrationEnabled(enabled) {
      await db.insert(mysqlSettings).values({ id: 1, registrationEnabled: enabled }).onDuplicateKeyUpdate({ set: { registrationEnabled: enabled } });
    },
    async getSourceMapping() {
      try {
        const [mapping] = await db.select({ mappings: mysqlSourceMapping.mappings, revision: mysqlSourceMapping.revision })
          .from(mysqlSourceMapping).where(eq(mysqlSourceMapping.id, 1)).limit(1);
        return mapping;
      } catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        if ((failure.cause?.code ?? failure.code) === "ER_NO_SUCH_TABLE") return;
        throw error;
      }
    },
    async initializeSourceMapping() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantSourceMapping (
        id INT PRIMARY KEY,
        mappings JSON NOT NULL,
        revision INT NOT NULL
      )`);
    },
    async writeSourceMapping(mappings, expectedRevision) {
      if (expectedRevision === 0) {
        try {
          await db.insert(mysqlSourceMapping).values({ id: 1, mappings, revision: 1 });
          return true;
        } catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) === "ER_DUP_ENTRY") return false;
          throw error;
        }
      }
      const [result] = await db.update(mysqlSourceMapping).set({ mappings, revision: expectedRevision + 1 })
        .where(and(eq(mysqlSourceMapping.id, 1), eq(mysqlSourceMapping.revision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async getModelRouting() {
      try {
        const [routing] = await db.select({ configuration: mysqlModelRouting.configuration, revision: mysqlModelRouting.revision })
          .from(mysqlModelRouting).where(eq(mysqlModelRouting.id, 1)).limit(1);
        return routing;
      } catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        if ((failure.cause?.code ?? failure.code) === "ER_NO_SUCH_TABLE") return;
        throw error;
      }
    },
    async initializeModelRouting() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantModelRouting (
        id INT PRIMARY KEY,
        configuration JSON NOT NULL,
        revision INT NOT NULL
      )`);
    },
    async writeModelRouting(configuration, expectedRevision) {
      if (expectedRevision === 0) {
        try {
          await db.insert(mysqlModelRouting).values({ id: 1, configuration, revision: 1 });
          return true;
        } catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) === "ER_DUP_ENTRY") return false;
          throw error;
        }
      }
      const [result] = await db.update(mysqlModelRouting).set({ configuration, revision: expectedRevision + 1 })
        .where(and(eq(mysqlModelRouting.id, 1), eq(mysqlModelRouting.revision, expectedRevision)));
      return result.affectedRows === 1;
    },
    async initialize() {
      if (initialized) return;
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantAdmin (
        id INT PRIMARY KEY,
        userName VARCHAR(64) NOT NULL DEFAULT 'admin',
        passwordHash VARCHAR(255) NOT NULL,
        sessionHash VARCHAR(64),
        sessionExpiresAt BIGINT NOT NULL DEFAULT 0,
        failedAttempts INT NOT NULL DEFAULT 0,
        lockedUntil BIGINT NOT NULL DEFAULT 0
      )`);
      if (!(await columns()).some(column => column.columnName === "userName")) {
        try { await db.execute(sql`ALTER TABLE multiTenantAdmin ADD COLUMN userName VARCHAR(64) NOT NULL DEFAULT 'admin'`); }
        catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) !== "ER_DUP_FIELDNAME") throw error;
          if (!(await columns()).some(column => column.columnName === "userName")) throw error;
        }
      }
      accountColumn = true;
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantUser (
        id VARCHAR(36) PRIMARY KEY,
        userName VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        userNameKey VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
        email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
        emailKey VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
        passwordHash VARCHAR(255) NOT NULL,
        failedAttempts INT NOT NULL DEFAULT 0,
        lockedUntil BIGINT NOT NULL DEFAULT 0,
        settings JSON,
        settingsRevision INT NOT NULL DEFAULT 0,
        disabled BOOLEAN NOT NULL DEFAULT FALSE,
        authVersion INT NOT NULL DEFAULT 0,
        createdAt BIGINT NOT NULL DEFAULT 0,
        lastLoginAt BIGINT NOT NULL DEFAULT 0
      )`);
      const userColumns = await columns("multiTenantUser");
      if ((userColumns.find(column => column.columnName === "userName")?.characterMaximumLength ?? 0) < 254) {
        await db.execute(sql`ALTER TABLE multiTenantUser MODIFY COLUMN userName VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL`);
      }
      if ((userColumns.find(column => column.columnName === "userNameKey")?.characterMaximumLength ?? 0) < 254) {
        await db.execute(sql`ALTER TABLE multiTenantUser MODIFY COLUMN userNameKey VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL`);
      }
      for (const [name, migration] of [
        ["settings", sql`ALTER TABLE multiTenantUser ADD COLUMN settings JSON`],
        ["email", sql`ALTER TABLE multiTenantUser ADD COLUMN email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`],
        ["emailVerified", sql`ALTER TABLE multiTenantUser ADD COLUMN emailVerified BOOLEAN NOT NULL DEFAULT FALSE`],
        ["emailKey", sql`ALTER TABLE multiTenantUser ADD COLUMN emailKey VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`],
        ["settingsRevision", sql`ALTER TABLE multiTenantUser ADD COLUMN settingsRevision INT NOT NULL DEFAULT 0`],
        ["disabled", sql`ALTER TABLE multiTenantUser ADD COLUMN disabled BOOLEAN NOT NULL DEFAULT FALSE`],
        ["authVersion", sql`ALTER TABLE multiTenantUser ADD COLUMN authVersion INT NOT NULL DEFAULT 0`],
        ["createdAt", sql`ALTER TABLE multiTenantUser ADD COLUMN createdAt BIGINT NOT NULL DEFAULT 0`],
        ["lastLoginAt", sql`ALTER TABLE multiTenantUser ADD COLUMN lastLoginAt BIGINT NOT NULL DEFAULT 0`],
      ] as const) {
        if (userColumns.some(column => column.columnName === name)) continue;
        try { await db.execute(migration); }
        catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) !== "ER_DUP_FIELDNAME"
            || !(await columns("multiTenantUser")).some(column => column.columnName === name)) throw error;
        }
      }
      const [emailIndexes] = await db.execute(sql`SHOW INDEX FROM multiTenantUser WHERE Key_name = 'multiTenantUserEmailKey'`);
      if (Array.isArray(emailIndexes) && !emailIndexes.length) {
        try { await db.execute(sql`CREATE UNIQUE INDEX multiTenantUserEmailKey ON multiTenantUser (emailKey)`); }
        catch (error) {
          const [existingIndexes] = await db.execute(sql`SHOW INDEX FROM multiTenantUser WHERE Key_name = 'multiTenantUserEmailKey'`);
          if (errorCode(error) !== "ER_DUP_KEYNAME" || !Array.isArray(existingIndexes) || !existingIndexes.length) throw error;
        }
      }
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantWebSession (
        tokenHash VARCHAR(64) PRIMARY KEY,
        userId VARCHAR(36) NOT NULL,
        role ENUM('admin', 'user') NOT NULL,
        expiresAt BIGINT NOT NULL,
        authVersion INT NOT NULL DEFAULT 0
      )`);
      if (!(await columns("multiTenantWebSession")).some(column => column.columnName === "authVersion")) {
        try { await db.execute(sql`ALTER TABLE multiTenantWebSession ADD COLUMN authVersion INT NOT NULL DEFAULT 0`); }
        catch (error) {
          const failure = error as { code?: string; cause?: { code?: string } };
          if ((failure.cause?.code ?? failure.code) !== "ER_DUP_FIELDNAME"
            || !(await columns("multiTenantWebSession")).some(column => column.columnName === "authVersion")) throw error;
        }
      }
      await db.execute(sql`CREATE TABLE IF NOT EXISTS multiTenantEmailCode (
        emailKey VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        purpose ENUM('register', 'bind', 'reset') NOT NULL,
        codeHash VARCHAR(64) NOT NULL,
        sentAt BIGINT NOT NULL,
        expiresAt BIGINT NOT NULL,
        attempts INT NOT NULL DEFAULT 0,
        consumedAt BIGINT NULL,
        PRIMARY KEY (emailKey, purpose)
      ) ENGINE=InnoDB`);
      initialized = true;
    },
    async issueEmailCode(record: EmailCodeRecord, cooldownMs: number) {
      return db.transaction(async tx => {
        const [current] = await tx.select().from(mysqlEmailCode)
          .where(and(eq(mysqlEmailCode.emailKey, record.emailKey), eq(mysqlEmailCode.purpose, record.purpose))).limit(1).for("update");
        if (current && record.sentAt - current.sentAt < cooldownMs) return false;
        if (current) {
          await tx.update(mysqlEmailCode).set({ codeHash: record.codeHash, sentAt: record.sentAt, expiresAt: record.expiresAt, attempts: 0, consumedAt: null })
            .where(and(eq(mysqlEmailCode.emailKey, record.emailKey), eq(mysqlEmailCode.purpose, record.purpose)));
        } else {
          await tx.insert(mysqlEmailCode).values(record);
        }
        return true;
      });
    },
    async getEmailCode(emailKey, purpose) {
      return (await db.select().from(mysqlEmailCode).where(and(eq(mysqlEmailCode.emailKey, emailKey), eq(mysqlEmailCode.purpose, purpose))).limit(1))[0];
    },
    async consumeEmailCode(emailKey: string, purpose: EmailCodePurpose, sentAt: number, matches: boolean, now: number) {
      return db.transaction(async tx => {
        const [current] = await tx.select().from(mysqlEmailCode)
          .where(and(eq(mysqlEmailCode.emailKey, emailKey), eq(mysqlEmailCode.purpose, purpose))).limit(1).for("update");
        if (!current || current.sentAt !== sentAt) return false;
        const condition = and(eq(mysqlEmailCode.emailKey, emailKey), eq(mysqlEmailCode.purpose, purpose), eq(mysqlEmailCode.sentAt, sentAt));
        if (current.expiresAt <= now || current.attempts >= 5 || current.consumedAt !== null) {
          if (current.consumedAt === null) await tx.update(mysqlEmailCode).set({ consumedAt: now }).where(condition);
          return false;
        }
        await tx.update(mysqlEmailCode).set(matches
          ? { consumedAt: now }
          : { attempts: current.attempts + 1, ...(current.attempts >= 4 ? { consumedAt: now } : {}) }).where(condition);
        if (matches) return true;
        return false;
      });
    },
    async getAdmin() {
      if (accountColumn === undefined) {
        const current = await columns();
        if (!current.length) return;
        accountColumn = current.some(column => column.columnName === "userName");
      }
      return (await db.select({ ...getTableColumns(mysqlAdmin), userName: accountColumn ? mysqlAdmin.userName : sql<string>`${"admin"}` })
        .from(mysqlAdmin).where(eq(mysqlAdmin.id, 1)).limit(1))[0];
    },
    async createAdmin(userName, passwordHash) {
      await db.insert(mysqlAdmin).values({ id: 1, userName, passwordHash });
    },
    async updateAdmin(values) {
      await db.update(mysqlAdmin).set(values).where(eq(mysqlAdmin.id, 1));
    },
    async getUser(userNameKey) {
      return (await db.select().from(mysqlUser).where(eq(mysqlUser.userNameKey, userNameKey)).limit(1))[0];
    },
    async getUserByEmail(emailKey) {
      return (await db.select().from(mysqlUser).where(eq(mysqlUser.emailKey, emailKey)).limit(1))[0];
    },
    async getUserById(id) {
      return (await db.select().from(mysqlUser).where(eq(mysqlUser.id, id)).limit(1))[0];
    },
    async createUser(user) {
      await db.insert(mysqlUser).values({ ...user, settings: {}, settingsRevision: 0 });
    },
    async bindUserEmail(id, email, version) {
      const [result] = await db.update(mysqlUser).set({ email, emailKey: email, emailVerified: true }).where(and(eq(mysqlUser.id, id), eq(mysqlUser.authVersion, version), eq(mysqlUser.disabled, false), eq(mysqlUser.emailVerified, false)));
      return result.affectedRows === 1;
    },
    async updateUser(id, values, expectedAuthVersion) {
      await db.update(mysqlUser).set(values).where(and(eq(mysqlUser.id, id),
        expectedAuthVersion === undefined ? undefined : eq(mysqlUser.authVersion, expectedAuthVersion)));
    },
    async completeUserLogin(id, expectedAuthVersion, at) {
      const [result] = await db.update(mysqlUser).set({ failedAttempts: 0, lockedUntil: 0, lastLoginAt: at })
        .where(and(eq(mysqlUser.id, id), eq(mysqlUser.disabled, false), eq(mysqlUser.authVersion, expectedAuthVersion)));
      return result.affectedRows === 1;
    },
    async listUsers(options) {
      const pattern = `%${options.search.replace(/[!%_]/g, "!$&")}%`;
      const condition = and(options.search ? or(sql`${mysqlUser.userNameKey} LIKE ${pattern} ESCAPE '!'`, sql`${mysqlUser.emailKey} LIKE ${pattern} ESCAPE '!'`) : undefined,
        options.status === "all" ? undefined : eq(mysqlUser.disabled, options.status === "disabled"));
      const [total] = await db.select({ value: count() }).from(mysqlUser).where(condition);
      const items = await db.select({ id: mysqlUser.id, userName: mysqlUser.userName, email: mysqlUser.email, disabled: mysqlUser.disabled,
        createdAt: mysqlUser.createdAt, lastLoginAt: mysqlUser.lastLoginAt }).from(mysqlUser).where(condition)
        .orderBy(desc(mysqlUser.createdAt), asc(mysqlUser.userNameKey)).limit(options.pageSize).offset((options.page - 1) * options.pageSize);
      return { items, total: total!.value };
    },
    async setUserDisabled(id, disabled) {
      const [result] = await db.update(mysqlUser).set({ disabled, authVersion: sql`${mysqlUser.authVersion} + 1` }).where(eq(mysqlUser.id, id));
      return result.affectedRows === 1;
    },
    async resetUserPassword(id, passwordHash) {
      const [result] = await db.update(mysqlUser).set({ passwordHash, failedAttempts: 0, lockedUntil: 0, authVersion: sql`${mysqlUser.authVersion} + 1` })
        .where(eq(mysqlUser.id, id));
      return result.affectedRows === 1;
    },
    async createWebSession(session) {
      await db.insert(mysqlWebSession).values(session);
    },
    async getWebSession(tokenHash) {
      try { return (await db.select().from(mysqlWebSession).where(eq(mysqlWebSession.tokenHash, tokenHash)).limit(1))[0]; }
      catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        if ((failure.cause?.code ?? failure.code) === "ER_NO_SUCH_TABLE") return;
        throw error;
      }
    },
    async expireWebSession(tokenHash) {
      await db.update(mysqlWebSession).set({ expiresAt: 0 }).where(eq(mysqlWebSession.tokenHash, tokenHash));
    },
    async writeUserSettings(userId, settings, expectedRevision) {
      const [result] = await db.update(mysqlUser).set({ settings, settingsRevision: expectedRevision + 1 })
        .where(and(eq(mysqlUser.id, userId), eq(mysqlUser.settingsRevision, expectedRevision)));
      return result.affectedRows === 1;
    },
  };
}
