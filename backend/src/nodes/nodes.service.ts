import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Subject } from 'rxjs';
import { Repository } from 'typeorm';
import { Room } from '../rooms/room.entity.js';
import { Node } from './node.entity.js';
import type { NodeStatus } from './nodes.dto.js';

/** Stores the nodes and tracks which of them are online. */
@Injectable()
export class NodesService {
  /** The online nodes and when each was last seen. Current at once, unlike the database. */
  private readonly online = new Map<string, Date>();
  private readonly changes = new Subject<NodeStatus>();
  /** One event each time a node goes online or offline. */
  readonly status$ = this.changes.asObservable();
  /** Settles when the last queued presence write has. */
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    @InjectRepository(Node) private readonly nodes: Repository<Node>,
    @InjectRepository(Room) private readonly rooms: Repository<Room>,
  ) {}

  list(): Promise<Node[]> {
    return this.nodes.find({ relations: { room: true }, order: { id: 'ASC' } });
  }

  async assignRoom(id: string, roomId: number | null): Promise<Node> {
    if (!(await this.nodes.existsBy({ id }))) throw new NotFoundException(`Node ${id} not found`);
    if (roomId !== null && !(await this.rooms.existsBy({ id: roomId }))) {
      throw new BadRequestException(`Room ${roomId} does not exist`);
    }
    await this.nodes.update({ id }, { roomId });
    return this.nodes.findOneOrFail({ where: { id }, relations: { room: true } });
  }

  /**
   * Tells whether a node is online.
   *
   * @param id Node ID.
   * @returns True if its last status was `online` and the broker has not dropped since.
   */
  isOnline(id: string): boolean {
    return this.online.has(id);
  }

  /**
   * Creates the node on first sight, otherwise updates it. The room assignment is never touched.
   * The in-memory state changes, and `status$` emits, before the database write.
   *
   * @param id Node ID.
   * @param online The reported state.
   * @param at When it was reported.
   * @returns Resolves once stored.
   * @throws If the database write fails.
   */
  setStatus(id: string, online: boolean, at = new Date()): Promise<void> {
    const changed = this.isOnline(id) !== online;
    if (online) this.online.set(id, at);
    else this.online.delete(id);
    if (changed) this.changes.next({ id, online, lastSeenAt: at });
    return this.write(() => this.nodes.upsert({ id, online, lastSeenAt: at }, ['id']));
  }

  /**
   * Marks every node offline, keeping `lastSeenAt`. Called when the broker drops, and on every
   * (re)connect before the retained statuses arrive and re-mark the live nodes. `status$` emits for
   * each node that was online.
   *
   * @returns Resolves once stored.
   * @throws If the database write fails.
   */
  markAllOffline(): Promise<void> {
    const gone = [...this.online];
    this.online.clear();
    for (const [id, lastSeenAt] of gone) this.changes.next({ id, online: false, lastSeenAt });
    return this.write(() => this.nodes.update({ online: true }, { online: false }));
  }

  /**
   * Runs presence writes one at a time, in call order, so a slow one cannot overwrite a later state.
   *
   * @param operation The write.
   * @returns Resolves once it has run.
   * @throws If the write fails; the writes queued after it still run.
   */
  private write(operation: () => Promise<unknown>): Promise<void> {
    const result = this.writes.then(operation).then(() => undefined);
    this.writes = result.catch(() => undefined); // the caller still gets the error
    return result;
  }
}
