import type { DeviceType } from './device.entity.js';

/** The volume buttons of anything with a speaker. */
const VOLUME = [
  { name: 'Volume up', description: 'Raises the volume one step' },
  { name: 'Volume down', description: 'Lowers the volume one step' },
  { name: 'Mute', description: 'Mutes or unmutes the sound' },
];

/** The unlearned buttons a new device of each type can start with, in order. */
export const BUTTON_TEMPLATES: Record<
  DeviceType,
  readonly { name: string; description: string }[]
> = {
  SPEAKER: [{ name: 'Power', description: 'Turns the speaker on or off' }, ...VOLUME],
  TV: [
    { name: 'Power', description: 'Turns the TV on or off' },
    ...VOLUME,
    { name: 'Channel up', description: 'Goes to the next channel' },
    { name: 'Channel down', description: 'Goes to the previous channel' },
    { name: 'Input', description: 'Changes the input source, such as HDMI 1' },
  ],
  FAN: [
    { name: 'Power', description: 'Turns the fan on or off' },
    { name: 'Speed', description: 'Changes the fan speed' },
    { name: 'Oscillation', description: 'Starts or stops the side-to-side swing' },
  ],
  AC: [],
  OTHER: [],
};
