import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Node } from './node.entity.js';

@Injectable()
export class NodesService {
  constructor(@InjectRepository(Node) private readonly nodes: Repository<Node>) {}

  /** Creates the node on first sight, otherwise updates it. The room assignment is never touched. */
  async setStatus(id: string, online: boolean, at = new Date()): Promise<void> {
    await this.nodes.upsert({ id, online, lastSeenAt: at }, ['id']);
  }

  /** Called on every broker (re)connect, before the retained statuses arrive and re-mark the live nodes. */
  async markAllOffline(): Promise<void> {
    await this.nodes.update({ online: true }, { online: false });
  }
}
