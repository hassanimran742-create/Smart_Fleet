import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { toApiError } from '../../../api/errors';
import { qk } from '../../../api/keys';
import { pickAndUploadFile } from '../../../api/upload';
import { useToast } from '../../../ui';
import { addTopupProof } from '../shared/api';

export interface TopupScreenshot {
  /** "Add screenshot" and "Change": pick, upload, then attach it to the request. A tap while busy is ignored. */
  add: () => void;
  busy: boolean;
  /** The line above the footer (ActionLine): an ApiError, or the words of a failed pick or upload. */
  error: unknown;
}

/**
 * b1208 (change 9, uploads §2.6): adds (or changes) the screenshot of a top-up being checked, from S6.
 * 1. Pick a picture from the library (as S5 does); cancelled does nothing, a refused permission says how to allow it.
 * 2. Upload it (`TOPUP_PROOF`), then `POST /payments/:id/proof`. The uploaded file is kept: if the second call got
 *    no answer, the next tap sends only it again (the same file answers as it did, never twice).
 * 3. Success: the request is updated in place, History and Home refresh, and "Screenshot added".
 * Failures: an upload that failed says "Upload failed. Try again." (pick again); `FILE_NOT_FOUND` drops the kept
 * file; `TOPUP_NOT_PENDING` says nothing and refetches, so the screen shows the office's decision.
 */
export function useTopupScreenshot(paymentId: string): TopupScreenshot {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const kept = useRef<string | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const add = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    const finish = () => {
      running.current = false;
      if (mounted.current) setBusy(false);
    };
    void (async () => {
      let fileId = kept.current;
      if (!fileId) {
        try {
          const picked = await pickAndUploadFile({ purpose: 'TOPUP_PROOF', quality: 0.5 });
          if (picked.status === 'cancelled') return finish();
          if (picked.status === 'denied') {
            if (mounted.current) setError(t('common.upload.libraryDenied'));
            return finish();
          }
          fileId = picked.file.fileId;
          kept.current = fileId;
        } catch {
          if (mounted.current) setError(t('common.upload.failed'));
          return finish();
        }
      }
      try {
        const payment = await addTopupProof(paymentId, fileId);
        kept.current = null;
        queryClient.setQueryData(qk.topups.byId(paymentId), payment);
        void queryClient.invalidateQueries({ queryKey: qk.topups.mine });
        if (mounted.current) toast.show({ message: t('topup.status.screenshotAdded'), tone: 'success' });
      } catch (thrown) {
        const failure = toApiError(thrown);
        if (failure.code === 'FILE_NOT_FOUND') kept.current = null;
        if (failure.code === 'TOPUP_NOT_PENDING') {
          kept.current = null;
          void queryClient.invalidateQueries({ queryKey: qk.topups.byId(paymentId) });
        } else if (mounted.current) {
          setError(failure);
        }
      }
      finish();
    })();
  }, [paymentId, queryClient, t, toast]);

  return { add, busy, error };
}
