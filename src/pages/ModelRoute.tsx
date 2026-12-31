import { lazy, useEffect, useState, type ComponentType } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useProjectRole } from '../auth/useProjectRole';
import { getProjectViewer, type ViewerEngine } from '../lib/api';
import { EmptyState } from '../components/EmptyState';
import { RouteFallback } from '../components/RouteFallback';
import type { ViewerUnavailable } from './ThreeDTest2';
import { isMirView } from '../components/model/MirIssueLayer';

const named = <T extends string>(p: Promise<Record<T, ComponentType<any>>>, key: T) =>
  p.then((m) => ({ default: m[key] }));
const AccModels = lazy(() => named(import('./AccModels'), 'AccModels'));
const ThreeDTest2 = lazy(() => named(import('./ThreeDTest2'), 'ThreeDTest2'));

/** Why 통합모델(3D) opened in the Autodesk viewer although the project uses the own engine (managers only). */
const FALLBACK_NOTE: Record<ViewerUnavailable, string> = {
  'no-mapping': '이 현장은 ACC 프로젝트가 아직 연결되지 않아 기존 뷰어에서 연결합니다.',
  'no-model': '통합모델(3D)용 모델이 아직 지정되지 않아 기존 뷰어로 표시합니다.',
  'no-tiles': '지정한 모델에 자체 엔진용 타일이 아직 없어 기존(Autodesk) 뷰어로 표시합니다. 타일을 만들면 자체 엔진으로 열립니다.',
};

/**
 * 통합모델(3D): the viewer the system admin chose for this project (0043 viewer_engine) — the own engine
 * (three.js + 3D Tiles) by default, the Autodesk viewer when set to 'aps' or when the own engine has nothing to show.
 */
export function ModelRoute({ purpose = 'model' }: { purpose?: 'model' | 'clash' | 'equip' } = {}) {
  const { projectId = '' } = useParams();
  const { profile } = useAuth();
  const { canManage } = useProjectRole(projectId);
  const [engine, setEngine] = useState<ViewerEngine | null>(null);
  const [fallback, setFallback] = useState<ViewerUnavailable | null>(null);
  const [params] = useSearchParams();
  const location = useLocation();
  // Links the own engine does not take open the Autodesk viewer: a version picked in 자료 관리 (?urn=), a viewpoint
  // saved in the Autodesk viewer, and the old IFC-viewer links. 이슈 「위치 보기」(?focusGlobalId=) and viewpoints saved
  // in the own engine open here.
  const state = location.state as Record<string, unknown> | null;
  const apsLink = params.has('urn')
    || !!(state && (('applyApsState' in state && !isMirView(state.applyApsState)) || 'openViewpoint' in state || 'focus' in state));

  useEffect(() => {
    let alive = true;
    setEngine(null);
    setFallback(null);
    void getProjectViewer(projectId).then((e) => { if (alive) setEngine(e); });
    return () => { alive = false; };
  }, [projectId, purpose]);

  if (!engine) return <RouteFallback />;
  const clash = purpose === 'clash';
  // 장비 운용(D57)은 자체 엔진의 통합모델 위에서만 된다 — 기존 뷰어로 대신하지 않고 까닭을 알린다.
  if (purpose === 'equip' && (engine === 'aps' || fallback)) {
    return <EmptyState title="장비 운용은 자체 엔진 통합모델에서 됩니다" desc={engine === 'aps' ? '이 현장의 통합모델은 Autodesk 뷰어로 설정되어 있습니다. 시스템 관리자가 뷰어를 자체 엔진으로 바꾸면 쓸 수 있습니다.' : '통합모델(3D)에 지정한 모델이 아직 없거나 자체 엔진용 타일이 만들어지지 않았습니다. 통합모델(3D) 메뉴에서 먼저 준비해 주세요.'} />;
  }
  if (engine === 'aps' || apsLink) return <AccModels key={`aps-${purpose}-${projectId}`} autoClash={clash} />;
  if (fallback) {
    const note = canManage || profile?.is_admin ? FALLBACK_NOTE[fallback].replace('통합모델(3D)', clash ? '간섭검토' : '통합모델(3D)') : undefined;
    return <AccModels key={`fallback-${purpose}-${projectId}`} autoClash={clash} notice={note} />;
  }
  return <ThreeDTest2 key={`mir-${purpose}-${projectId}`} variant="svf" project purpose={purpose} onUnavailable={setFallback} />;
}

/**
 * 공정·공사비(4D/5D): 자체 엔진 화면(단계 시트 + 하단 도크). Autodesk 뷰어 현장('aps')은 예전 공정관리(4D) 화면.
 * 이 화면의 상태(공정표·기준일·숨김·색)는 이 화면 안에만 있다 — 다른 메뉴(통합모델 등)는 새 화면으로 열려 영향을 받지 않는다.
 */
export function FourDFiveDRoute() {
  const { projectId = '' } = useParams();
  const [engine, setEngine] = useState<ViewerEngine | null>(null);
  useEffect(() => {
    let alive = true;
    setEngine(null);
    void getProjectViewer(projectId).then((e) => { if (alive) setEngine(e); });
    return () => { alive = false; };
  }, [projectId]);
  if (!engine) return <RouteFallback />;
  if (engine === 'aps') return <AccModels key={`aps-fourd-${projectId}`} mode4d />;
  return <ThreeDTest2 key={`sim45d-${projectId}`} variant="svf" sim />;
}

export default ModelRoute;
