import * as Dialog from '@radix-ui/react-dialog';
import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api, HttpError, type Room } from '../../api/client';
import { useInventoryMutation } from '../../api/hub';
import { roomSchema, type RoomFields } from './form';

/** Room editors can create, update or explicitly confirm deletion of an existing room. */
type Action = { room?: never; remove?: never } | { room: Room; remove?: boolean };

/** Map known REST failures to localized feedback. @param error Mutation failure. @returns Translation key. */
function message(error: Error) {
  if (error instanceof HttpError) {
    if (error.status === 409) return 'duplicate';
    if (error.status === 400) return 'invalid';
    if (error.status === 404) return 'missing';
  }
  return 'saveFailed';
}

/** Submit trimmed fields or an explicit deletion. @param props Current action and close callback. @returns Modal content. */
function Editor({ action: { room, remove }, close }: { action: Action; close: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RoomFields>({
    resolver: zodResolver(roomSchema),
    defaultValues: { name: room?.name ?? '', description: room?.description ?? '' },
  });
  const save = useInventoryMutation(async (values: RoomFields) => {
    if (remove) {
      await api.deleteRoom(room.id);
      void navigate('/rooms', { replace: true });
    } else {
      const fields = { name: values.name, description: values.description || null };
      if (room) await api.updateRoom(room.id, fields);
      else await api.createRoom(fields);
    }
  });
  const title = remove ? 'delete' : room ? 'edit' : 'newRoom';
  return (
    <Dialog.Content
      className="dialog"
      aria-describedby={undefined}
      onEscapeKeyDown={(event) => {
        if (save.isPending) event.preventDefault();
      }}
      onPointerDownOutside={(event) => {
        if (save.isPending) event.preventDefault();
      }}
    >
      <div className="flex items-center justify-between">
        <Dialog.Title>{t(title)}</Dialog.Title>
        <Dialog.Close disabled={save.isPending} className="icon-button" aria-label={t('close')}>
          <X />
        </Dialog.Close>
      </div>
      <form
        noValidate
        onSubmit={handleSubmit((values) => save.mutate(values, { onSuccess: close }))}
      >
        {remove ? (
          <p>{t('confirmDelete', { name: room.name })}</p>
        ) : (
          <>
            <label>
              {t('roomName')}
              <input
                {...register('name')}
                dir="auto"
                placeholder={t('example')}
                aria-invalid={!!errors.name}
              />
              {errors.name && (
                <span className="error" role="alert">
                  {t('invalidName')}
                </span>
              )}
            </label>
            <label>
              {t('description')} <small>({t('optional')})</small>
              <textarea
                {...register('description')}
                dir="auto"
                rows={3}
                aria-invalid={!!errors.description}
              />
              {errors.description && (
                <span className="error" role="alert">
                  {t('invalidDescription')}
                </span>
              )}
            </label>
          </>
        )}
        {save.error && (
          <p role="alert" className="error">
            {t(message(save.error))}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-3">
          <Dialog.Close type="button" disabled={save.isPending} className="button">
            {t('cancel')}
          </Dialog.Close>
          <button className={remove ? 'button danger' : 'button primary'} disabled={save.isPending}>
            {t(save.isPending ? 'working' : remove ? 'delete' : room ? 'save' : 'create')}
          </button>
        </div>
      </form>
    </Dialog.Content>
  );
}

/** Open a fresh editor on each invocation. @param action Target room, if any. @returns Trigger and accessible dialog. */
export function RoomDialog(action: Action) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const Icon = action.remove ? Trash2 : action.room ? Pencil : Plus;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        className={action.remove ? 'button delete' : action.room ? 'button' : 'button primary'}
      >
        <Icon size={17} />
        {t(action.remove ? 'delete' : action.room ? 'edit' : 'newRoom')}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Editor action={action} close={() => setOpen(false)} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
