import { MigrationInterface, QueryRunner } from 'typeorm';

export class Init1796541570597 implements MigrationInterface {
  name = 'Init1796541570597';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "rooms" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "name" varchar NOT NULL, "description" text, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "UQ_48b79438f8707f3d9ca83d85ea0" UNIQUE ("name"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "nodes" ("id" varchar PRIMARY KEY NOT NULL, "roomId" integer, "online" boolean NOT NULL DEFAULT (0), "lastSeenAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`,
    );
    await queryRunner.query(
      `CREATE TABLE "temporary_nodes" ("id" varchar PRIMARY KEY NOT NULL, "roomId" integer, "online" boolean NOT NULL DEFAULT (0), "lastSeenAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "FK_cb38e1e4c37355cf15f9f895653" FOREIGN KEY ("roomId") REFERENCES "rooms" ("id") ON DELETE SET NULL ON UPDATE NO ACTION)`,
    );
    await queryRunner.query(
      `INSERT INTO "temporary_nodes"("id", "roomId", "online", "lastSeenAt", "createdAt", "updatedAt") SELECT "id", "roomId", "online", "lastSeenAt", "createdAt", "updatedAt" FROM "nodes"`,
    );
    await queryRunner.query(`DROP TABLE "nodes"`);
    await queryRunner.query(`ALTER TABLE "temporary_nodes" RENAME TO "nodes"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "nodes" RENAME TO "temporary_nodes"`);
    await queryRunner.query(
      `CREATE TABLE "nodes" ("id" varchar PRIMARY KEY NOT NULL, "roomId" integer, "online" boolean NOT NULL DEFAULT (0), "lastSeenAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`,
    );
    await queryRunner.query(
      `INSERT INTO "nodes"("id", "roomId", "online", "lastSeenAt", "createdAt", "updatedAt") SELECT "id", "roomId", "online", "lastSeenAt", "createdAt", "updatedAt" FROM "temporary_nodes"`,
    );
    await queryRunner.query(`DROP TABLE "temporary_nodes"`);
    await queryRunner.query(`DROP TABLE "nodes"`);
    await queryRunner.query(`DROP TABLE "rooms"`);
  }
}
