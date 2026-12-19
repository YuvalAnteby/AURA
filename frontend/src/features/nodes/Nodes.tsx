import { ChevronRight, Radio, Router } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, type HubNode, type Room } from '../../api/client';
import { useInventoryMutation, type Inventory } from '../../api/hub';

/** Assign a room on explicit selection. @param props Node and available rooms. @returns Controlled picker and errors. */
function Assignment({ node, rooms }: { node: HubNode; rooms: Room[] }) {
  const { t } = useTranslation();
  const assign = useInventoryMutation((roomId: number | null) => api.assignRoom(node.id, roomId));
  return (
    <div className="assignment">
      <select
        aria-label={t('assignment', { id: node.id })}
        disabled={assign.isPending || !rooms.length}
        value={node.roomId ?? ''}
        onChange={(event) =>
          assign.mutate(event.target.value === '' ? null : Number(event.target.value))
        }
      >
        <option value="">{t('unassigned')}</option>
        {rooms.map((room) => (
          <option dir="auto" key={room.id} value={room.id}>
            {room.name}
          </option>
        ))}
      </select>
      {assign.isError && (
        <p role="alert" className="error">
          {t('assignFailed')}
        </p>
      )}
    </div>
  );
}

/** Show node presence and room assignment. @param props Inventory and display context. @returns Node list or discovery guidance. */
export function Nodes({
  inventory,
  preview = false,
  assigned = false,
}: {
  inventory: Inventory;
  preview?: boolean;
  assigned?: boolean;
}) {
  const { nodes, rooms, live } = inventory;
  const { t, i18n } = useTranslation();
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <section>
      <div className="section-heading">
        <h2>{t(assigned ? 'roomNodes' : 'nodes')}</h2>
        {(preview || assigned) && (
          <Link className="text-button" to="/nodes">
            {t('viewNodes')} <ChevronRight className="directional" size={17} />
          </Link>
        )}
      </div>
      {!nodes.length ? (
        <div className="panel empty">
          <div className="empty-icon">
            <Radio />
          </div>
          <h3>{t(assigned ? 'noAssigned' : 'noNodes')}</h3>
          <p>{t(assigned ? 'assignHelp' : 'nodesHelp')}</p>
        </div>
      ) : (
        <ul className={`panel node-list ${preview ? 'preview' : ''}`}>
          {(preview ? nodes.slice(0, 4) : nodes).map((node) => {
            const status = !live ? 'unknown' : node.online ? 'online' : 'offline';
            return (
              <li key={node.id}>
                <span className="tile">
                  <Router />
                </span>
                <div className="node-info">
                  <h3 dir="ltr">{node.id}</h3>
                  {preview ? (
                    <p>
                      <bdi>{node.room?.name ?? t('unassigned')}</bdi>
                    </p>
                  ) : (
                    <p>
                      {t('statusChanged')}:{' '}
                      {node.lastSeenAt ? (
                        <time dateTime={node.lastSeenAt}>
                          {dates.format(new Date(node.lastSeenAt))}
                        </time>
                      ) : (
                        t('unknown')
                      )}
                    </p>
                  )}
                </div>
                <span className={`badge ${status}`}>
                  <i className={`dot ${status}`} />
                  {t(status)}
                </span>
                {!preview && <Assignment node={node} rooms={rooms} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
