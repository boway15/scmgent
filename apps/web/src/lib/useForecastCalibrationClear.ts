import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  horizonFiltersToCalibrationClear,
  runForecastCalibrationClear,
  type ForecastHorizonCalibrationQuery,
} from '@/lib/forecast-calibration-clear';

export function useForecastCalibrationClear(versionId: string) {
  const qc = useQueryClient();
  const [clearing, setClearing] = useState(false);

  const clearAll = async () => {
    setClearing(true);
    try {
      return await runForecastCalibrationClear(versionId, { scope: 'all' }, qc);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '清除失败');
      return { committed: false };
    } finally {
      setClearing(false);
    }
  };

  const clearFiltered = async (filters: ForecastHorizonCalibrationQuery) => {
    setClearing(true);
    try {
      const scoped = horizonFiltersToCalibrationClear(filters);
      if (!scoped) {
        window.alert('当前未设置筛选条件。请使用「清除本版全部校准」，或先查询后再按筛选清除。');
        return { committed: false };
      }
      return await runForecastCalibrationClear(
        versionId,
        { scope: 'filtered', filters: scoped },
        qc,
      );
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '清除失败');
      return { committed: false };
    } finally {
      setClearing(false);
    }
  };

  return { clearAll, clearFiltered, clearing };
}