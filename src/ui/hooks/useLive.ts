import { useEffect, useState } from 'react';
import type { LiveSetting } from '../../engine/settings/LiveSetting';

/** Follow a live setting from React (re-renders when the menu changes it). */
export function useLive<T>(setting: LiveSetting<T>): T {
  const [value, setValue] = useState(setting.value);
  useEffect(() => setting.subscribe(setValue), [setting]);
  return value;
}
