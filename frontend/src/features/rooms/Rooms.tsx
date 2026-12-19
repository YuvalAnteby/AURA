import { ArrowLeft, Armchair, ChevronRight, DoorOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import type { Inventory } from '../../api/hub';
import { Nodes } from '../nodes/Nodes';
import { RoomDialog } from './RoomDialog';

/** Render room links and counts. @param props Current hub inventory. @returns Room cards or onboarding. */
export function Rooms({ inventory: { rooms, nodes, live } }: { inventory: Inventory }) {
  const { t } = useTranslation();
  return (
    <section>
      <div className="section-heading">
        <h2>{t('myRooms')}</h2>
        <RoomDialog />
      </div>
      {!rooms.length ? (
        <div className="panel empty">
          <div className="empty-icon">
            <DoorOpen />
          </div>
          <h3>{t('noRooms')}</h3>
          <p>{t('roomsHelp')}</p>
        </div>
      ) : (
        <div className="rooms">
          {rooms.map((room) => {
            const assigned = nodes.filter((node) => node.roomId === room.id);
            return (
              <Link className="panel room" key={room.id} to={`/rooms/${room.id}`}>
                <span className="tile">
                  <Armchair />
                </span>
                <div className="min-w-0 flex-1">
                  <h3>
                    <bdi>{room.name}</bdi>
                  </h3>
                  {room.description && (
                    <p className="line-clamp-2">
                      <bdi>{room.description}</bdi>
                    </p>
                  )}
                  <small>
                    {assigned.length === 0 ? (
                      t('noAssigned')
                    ) : live ? (
                      <>
                        {t('onlineCount')}:{' '}
                        <bdi dir="ltr">
                          {assigned.filter((n) => n.online).length} / {assigned.length}
                        </bdi>
                      </>
                    ) : (
                      `${t('nodes')}: ${assigned.length}`
                    )}
                  </small>
                </div>
                <ChevronRight className="directional" size={19} />
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Resolve the route using the room list, including a deleted room. @param props Hub inventory. @returns Details and node assignments. */
export function RoomDetail({ inventory }: { inventory: Inventory }) {
  const { id } = useParams();
  const { t } = useTranslation();
  const room = inventory.rooms.find((item) => String(item.id) === id);
  return (
    <>
      <Link to="/rooms" className="text-button self-start">
        <ArrowLeft size={17} className="directional" />
        {t('back')}
      </Link>
      {room ? (
        <>
          <section className="panel detail">
            <div className="min-w-0 flex-1">
              <h2>
                <bdi>{room.name}</bdi>
              </h2>
              <p className="whitespace-pre-wrap">
                <bdi>{room.description}</bdi>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <RoomDialog room={room} />
              <RoomDialog room={room} remove />
            </div>
          </section>
          <Nodes
            assigned
            inventory={{
              ...inventory,
              nodes: inventory.nodes.filter((node) => node.roomId === room.id),
            }}
          />
        </>
      ) : (
        <p role="alert">{t('missing')}</p>
      )}
    </>
  );
}
