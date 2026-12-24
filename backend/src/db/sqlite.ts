import type { DataSource } from 'typeorm';

/**
 * A prepared statement of the shared connection. Every call runs synchronously.
 *
 * @typeParam Row Shape of a result row.
 */
export interface SqliteStatement<Row> {
  /**
   * Runs a query.
   *
   * @param values The bound parameters.
   * @returns The first row, or undefined if there is none.
   * @throws If the statement fails.
   */
  get(...values: unknown[]): Row | undefined;
  /**
   * Runs a query.
   *
   * @param values The bound parameters.
   * @returns All rows.
   * @throws If the statement fails.
   */
  all(...values: unknown[]): Row[];
  /**
   * Runs a write.
   *
   * @param values The bound parameters.
   * @returns The number of changed rows and the last inserted row ID.
   * @throws If the statement fails, such as on a broken constraint.
   */
  run(...values: unknown[]): { changes: number; lastInsertRowid: number };
}

/** The part of the `better-sqlite3` connection that the services use. */
export interface SqliteConnection {
  /**
   * Compiles a statement.
   *
   * @typeParam Row Shape of a result row.
   * @param sql One SQL statement.
   * @returns The prepared statement.
   * @throws If the SQL is invalid.
   */
  prepare<Row = unknown>(sql: string): SqliteStatement<Row>;
  /**
   * Wraps synchronous work in a transaction.
   *
   * @typeParam T What the work returns.
   * @param work The statements to run; it must not return a promise.
   * @returns A function that runs the work, commits, and returns its result; if the work throws, it
   *   rolls back and rethrows.
   */
  transaction<T>(work: () => T): () => T;
}

/**
 * Gets the connection that TypeORM itself uses. Statements run on it synchronously, so no other
 * request can come between a check and the write that depends on it.
 *
 * @param dataSource The app's data source.
 * @returns The shared connection.
 * @throws If the data source is not connected.
 */
export async function sqliteConnection(dataSource: DataSource): Promise<SqliteConnection> {
  const connection: SqliteConnection = await dataSource.createQueryRunner().connect();
  return connection;
}
