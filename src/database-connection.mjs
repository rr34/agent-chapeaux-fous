import mysql from "mysql2/promise";
import { currentPersonId } from "./person-context.mjs";
import { MariaDatabaseSync } from "./mariadb-sync.mjs";

export function openApplicationDatabase(target) {
  if (target?.engine === "mariadb") return new MariaDatabaseSync(target.connection);
  throw new Error("A MariaDB application database target is required");
}


export function openApplicationReadPool(target) {
  if (target?.engine !== "mariadb") throw new Error("A MariaDB application database target is required");
  const pool = mysql.createPool({
    ...target.connection, charset: "utf8mb4", supportBigNumbers: true, bigNumberStrings: true,
    connectionLimit: 2, queueLimit: 12,
  });
  return {
    async all(sql, parameters, signal) {
      signal?.throwIfAborted();
      const personId = currentPersonId();
      const connection = await pool.getConnection();
      try {
        signal?.throwIfAborted();
        await connection.execute("SET @timev3_person_id = ?", [personId]);
        signal?.throwIfAborted();
        const [rows] = await connection.execute({ sql, timeout: 15_000 }, parameters);
        return rows;
      } catch (error) {
        if (error.code === "PROTOCOL_SEQUENCE_TIMEOUT") connection.destroy();
        throw error;
      } finally {
        connection.release();
      }
    },
    close() { return pool.end(); },
  };
}
