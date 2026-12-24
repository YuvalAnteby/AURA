import { MigrationInterface, QueryRunner } from 'typeorm';

/** Add appliances and their learned actions without rebuilding rooms or nodes. */
export class Remotes1797672320689 implements MigrationInterface {
  name = 'Remotes1797672320689';

  /**
   * Create remote storage.
   * @param {QueryRunner} queryRunner Migration connection.
   * @returns {Promise<void>} Rejects on SQL failure.
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "devices" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        "roomId" integer NOT NULL,
        "nodeId" varchar,
        "name" varchar NOT NULL,
        "description" text,
        "type" varchar NOT NULL,
        "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
        "updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
        CONSTRAINT "device_name" CHECK (trim(name, char(9,10,11,12,13,32,160)) <> ''),
        CONSTRAINT "device_type" CHECK (type IN ('TV','AC','SPEAKER','FAN','OTHER')),
        CONSTRAINT "FK_f675c7104972a0372b2c2656b9b" FOREIGN KEY ("roomId") REFERENCES "rooms" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "FK_5ea8b93309cb55c70e2c9e12118" FOREIGN KEY ("nodeId") REFERENCES "nodes" ("id") ON DELETE SET NULL ON UPDATE NO ACTION)`);
    await queryRunner.query(
      `CREATE INDEX "IDX_5ea8b93309cb55c70e2c9e1211" ON "devices" ("nodeId") `,
    );
    await queryRunner.query(`CREATE TABLE "buttons" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        "deviceId" integer NOT NULL,
        "name" varchar NOT NULL,
        "description" text,
        "signal" text,
        "learnedAt" datetime,
        "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
        "updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
        CONSTRAINT "button_learned" CHECK ((signal IS NULL) = (learnedAt IS NULL)),
        CONSTRAINT "button_signal" CHECK (signal IS NULL OR (json_valid(signal) AND json_type(signal) = 'object')),
        CONSTRAINT "button_name" CHECK (trim(name, char(9,10,11,12,13,32,160)) <> ''),
        CONSTRAINT "FK_119de9682458771a3c3236bd33e" FOREIGN KEY ("deviceId") REFERENCES "devices" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`);
    // TypeORM cannot see these expression indexes or the triggers below. A later migration that
    // rebuilds nodes, devices or buttons must follow "Rebuilding tables" in backend/README.md.
    const normalized = 'trim(name, char(9,10,11,12,13,32,160)) COLLATE NOCASE';
    await queryRunner.query(
      `CREATE UNIQUE INDEX devices_room_name ON devices(roomId, ${normalized})`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX buttons_device_name ON buttons(deviceId, ${normalized})`,
    );

    for (const [suffix, event] of [
      ['insert', 'INSERT'],
      ['update', 'UPDATE OF nodeId, roomId'],
    ] as const) {
      await queryRunner.query(`CREATE TRIGGER devices_route_${suffix}
        BEFORE ${event} ON devices
        WHEN NEW.nodeId IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM nodes WHERE id = NEW.nodeId AND roomId = NEW.roomId
        )
        BEGIN
   SELECT RAISE(ABORT, 'Node must belong to the device room');
        END`);
    }
    await queryRunner.query(`CREATE TRIGGER nodes_detach_devices
        AFTER UPDATE OF roomId ON nodes WHEN OLD.roomId IS NOT NEW.roomId
        BEGIN
   UPDATE devices SET nodeId = NULL, updatedAt = CURRENT_TIMESTAMP
   WHERE nodeId = NEW.id AND roomId IS NOT NEW.roomId;
        END`);
  }
  /**
   * Drop remote data.
   * @param {QueryRunner} queryRunner Migration connection.
   * @returns {Promise<void>} Rejects on SQL failure.
   */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TRIGGER nodes_detach_devices');
    await queryRunner.query('DROP TABLE buttons');
    await queryRunner.query('DROP TABLE devices');
  }
}
