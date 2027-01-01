import { useEffect, useState } from 'react';
import { todayISO } from '../../lib/dashboard';
import { errMessage } from '../../lib/errors';
import { loadSiteProgress, type SiteProgressLoad } from '../../lib/sim45d/siteProgressData';

/** 공정률 자동 계산(시험 메뉴를 켠 현장만 — on). 공정현황·사업개요가 같이 쓴다. */
export function useSiteProgress(projectId: string, on: boolean): { load: SiteProgressLoad | null; loading: boolean; error: string } {
  const [state, setState] = useState<{ of: string; load: SiteProgressLoad | null; error: string } | null>(null);
  useEffect(() => {
    if (!on || !projectId) return;
    let live = true;
    loadSiteProgress(projectId, todayISO())
      .then((load) => { if (live) setState({ of: projectId, load, error: '' }); })
      .catch((e) => { if (live) setState({ of: projectId, load: null, error: errMessage(e) }); });
    return () => { live = false; };
  }, [projectId, on]);
  const cur = on && state?.of === projectId ? state : null;
  return { load: cur?.load ?? null, loading: on && !cur, error: cur?.error ?? '' };
}
