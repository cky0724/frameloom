import { isAbsolute } from "node:path";
import { openDatabase } from "@toonflow/multi-tenant-db";

const directory = process.argv[2];
if (!directory || !isAbsolute(directory)) throw new Error("请指定已初始化多租户的绝对数据目录");
try {
  const db = await openDatabase(directory);
  if (!db || !await db.getAdmin()) throw new Error();
  await db.initializeRechargeOrders();
} catch {
  console.error("充值订单表初始化失败，请检查多租户数据库和权限");
  process.exit(1);
}
console.log("充值订单表已就绪");
process.exit(0);
