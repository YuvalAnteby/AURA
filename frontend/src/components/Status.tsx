import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, DoorOpen, Radio, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Hub } from '../api/hub';

/** Render separate API and MQTT states. @param props Hub snapshot. @returns Labeled indicators. */
export function Connections({ hub }: { hub: Hub }) {
  const { t } = useTranslation();
  const api =
    hub.status === 'checking'
      ? 'checking'
      : hub.status === 'unreachable'
        ? 'disconnected'
        : 'connected';
  const mqtt = api === 'connected' ? hub.health.data?.mqtt : 'unknown';
  return (
    <div className="connections">
      <span>
        <i className={`dot ${api}`} />
        {t('backend')} · {t(api)}
      </span>
      <span>
        <i className={`dot ${mqtt}`} />
        MQTT · {t(mqtt ?? 'unknown')}
      </span>
    </div>
  );
}

/** Explain connection failures without reporting stale node status. @param props Hub queries. @returns Alert or nothing. */
export function Warning({ hub }: { hub: Hub }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const message =
    hub.status === 'unreachable'
      ? 'networkHelp'
      : hub.rooms.isError || hub.nodes.isError
        ? 'loadFailed'
        : hub.status === 'brokerDown'
          ? 'stale'
          : null;
  if (!message) return null;
  return (
    <div role="alert" className="warning">
      <CircleAlert size={19} />
      <span className="flex-1">{t(message)}</span>
      <button className="text-button" onClick={() => void client.invalidateQueries()}>
        <RefreshCw size={15} /> {t('retry')}
      </button>
    </div>
  );
}

/** Display the hub overview. @param props Hub queries. @returns Current status and inventory counts. */
export function Summary({ hub }: { hub: Hub }) {
  const { t } = useTranslation();
  const nodes = hub.nodes.data;
  const presence = hub.status === 'healthy' && nodes && !hub.nodes.isError;
  return (
    <section className="summary">
      <div className="relative z-10">
        <p className="eyebrow">
          <span>AURA · </span>
          {t('systemStatus')}
        </p>
        <h2>{t(hub.status)}</h2>
        <Connections hub={hub} />
        <dl className="metrics">
          <div>
            <DoorOpen />
            <dt>{t('rooms')}</dt>
            <dd>{hub.rooms.isError ? '—' : (hub.rooms.data?.length ?? '—')}</dd>
          </div>
          <div>
            <Radio />
            <dt>{t('onlineCount')}</dt>
            <dd dir="ltr">
              {presence ? `${nodes.filter((n) => n.online).length} / ${nodes.length}` : '—'}
            </dd>
          </div>
        </dl>
      </div>
      <img className="hub-art" src="/hub.svg" alt="" />
    </section>
  );
}
