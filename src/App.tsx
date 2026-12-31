import { lazy, Suspense, type ComponentType, type ReactElement } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { UiIconSprite } from './components/icons/UiIcon';
import { DialogHost } from './components/DialogHost';
import { RouteFallback } from './components/RouteFallback';
// 셸/경량 페이지는 즉시 로드(첫 진입 지연 최소화).
import { Login } from './pages/Login';
import { ProjectSelect } from './pages/ProjectSelect';
import { ProjectShell } from './pages/ProjectShell';

// Q1 코드 스플리팅 — 무거운 의존성(APS 뷰어·web-ifc·pdfjs·mammoth/xlsx·recharts)을 안은
// 페이지는 지연 로드해 초기 번들에서 분리한다. named export → default 로 감싼다.
const named = <T extends string>(p: Promise<Record<T, ComponentType<any>>>, key: T) =>
  p.then((m) => ({ default: m[key] }));
// 포털 화면도 지연 로드: 사업개요·공정·기성(recharts), 이슈(xlsx 내보내기·pdf 미리보기)가 로그인 화면 번들에
// 끌려오지 않게(전에는 첫 화면이 charts·pdf·docs 청크 ≈1.1MB 를 함께 받음).
const Dashboard = lazy(() => named(import('./pages/Dashboard'), 'Dashboard'));
const Schedule = lazy(() => named(import('./pages/Schedule'), 'Schedule'));
const DailyLogs = lazy(() => named(import('./pages/DailyLogs'), 'DailyLogs'));
const Issues = lazy(() => named(import('./pages/Issues'), 'Issues'));
const Billing = lazy(() => named(import('./pages/Billing'), 'Billing'));
const Board = lazy(() => named(import('./pages/Board'), 'Board'));
const ProjectMembers = lazy(() => named(import('./pages/ProjectMembers'), 'ProjectMembers'));
const DocumentManager = lazy(() => named(import('./pages/DocumentManager'), 'DocumentManager'));
const Drawings = lazy(() => named(import('./pages/Drawings'), 'Drawings'));
const Quantities = lazy(() => named(import('./pages/Quantities'), 'Quantities'));
const Admin = lazy(() => named(import('./pages/Admin'), 'Admin'));
const FileViewer = lazy(() => named(import('./pages/FileViewer'), 'FileViewer'));
const StyleGuide = lazy(() => named(import('./pages/StyleGuide'), 'StyleGuide'));
// 3D뷰(신규 테스트) — 자체 뷰어 엔진(Three.js+web-ifc)을 네이티브 메뉴로 검증.
const ThreeDTest = lazy(() => named(import('./pages/ThreeDTest'), 'ThreeDTest'));
// 3D뷰(신규 테스트 2차) — 표준 3D Tiles + three.js 엔진 시제품(D23). 기존 화면과 비교용.
const ThreeDTest2 = lazy(() => named(import('./pages/ThreeDTest2'), 'ThreeDTest2'));
const ModelRoute = lazy(() => named(import('./pages/ModelRoute'), 'ModelRoute'));
const FourDFiveDRoute = lazy(() => named(import('./pages/ModelRoute'), 'FourDFiveDRoute'));
// 신엔진 시험(D41): 시험 메뉴를 켠 현장에만(메뉴 설정 'lab'). 기존 통합모델(3D)과 코드·상태·데이터가 따로.
const LabModel = lazy(() => named(import('./pages/LabModel'), 'LabModel'));
const Tbm = lazy(() => named(import('./pages/Tbm'), 'Tbm'));
const TbmPublic = lazy(() => named(import('./pages/TbmPublic'), 'TbmPublic'));

function Protected({ children }: { children: ReactElement }) {
  const { session, loading } = useAuth();
  if (loading) {
    return (
      <div className="auth-screen">
        <p className="muted">로딩 중…</p>
      </div>
    );
  }
  if (!session) return <Navigate to="/login" replace />;
  return children;
}

function AdminOnly({ children }: { children: ReactElement }) {
  const { session, profile, loading } = useAuth();
  if (loading || (session && !profile)) {
    return (
      <div className="auth-screen">
        <p className="muted">권한 확인 중…</p>
      </div>
    );
  }
  if (!session) return <Navigate to="/login" replace />;
  if (!profile?.is_admin) return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  return (
    <AuthProvider>
      <UiIconSprite />
      <DialogHost />
      <BrowserRouter>
        <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            path="/"
            element={
              <Protected>
                <ProjectSelect />
              </Protected>
            }
          />
          {/* Project portal (사업개요 대시보드 + 좌측 모듈 메뉴) */}
          <Route
            path="/project/:projectId"
            element={
              <Protected>
                <ProjectShell />
              </Protected>
            }
          >
            <Route index element={<Dashboard />} />
            <Route path="schedule" element={<Schedule />} />
            <Route path="logs" element={<DailyLogs />} />
            <Route path="issues" element={<Issues />} />
            <Route path="billing" element={<Billing />} />
            <Route path="board" element={<Board />} />
            {/* Modules with their own sub-tree — rendered inside the shell so the
                left module rail stays put and only the right side changes. */}
            {/* 통합모델(3D) · 공정관리(4D) · 간섭검토 — 모두 APS(ACC) 뷰어 기반(S52).
                각 모듈은 자료관리에서 고정한 자기 전용 모델(통합=acc_default,
                4D=acc_4d, 간섭=acc_clash)을 독립적으로 연다. IFC 뷰어(Workspace)와
                'ACC 모델' 단독 메뉴는 제거됨. */}
            {/* key 로 메뉴마다 별도 인스턴스 강제 — 같은 컴포넌트 타입이라 React 가
                인스턴스를 재사용하면 init effect([])·mode refs 가 첫 진입 모드로 고정돼
                세 뷰가 연동되는 문제가 생긴다(S52 버그). */}
            {/* 통합모델(3D): 현장별 뷰어(0043) — 기본 자체 엔진, 'aps' 현장·타일 없는 모델은 기존 Autodesk 뷰어. */}
            <Route path="model" element={<ModelRoute key="model" />} />
            {/* 예전 공정관리(4D) 주소 → 공정·공사비(4D/5D)(D40). */}
            <Route path="viewer" element={<Navigate to="../4d5d" replace />} />
            {/* 예전 하도급내역 주소(D42 로 메뉴·기능 삭제) → 사업개요. */}
            <Route path="subcontracts" element={<Navigate to=".." replace />} />
            {/* 간섭검토 = APS(ACC) 모델 위 간섭(S49). */}
            {/* 간섭검토: 현장별 뷰어(0043) — 자체 엔진(간섭 모델 acc_clash), 'aps' 현장·타일 없는 모델은 기존 뷰어. */}
            <Route path="clash" element={<ModelRoute key="clash" purpose="clash" />} />
            {/* 3D뷰(신규 테스트) — iframe 없이 자체 뷰어를 직접 띄우는 실험 메뉴. */}
            <Route path="model-test" element={<ThreeDTest />} />
            {/* One page, two tilesets: the keys make switching between them start a fresh viewer. */}
            <Route path="model-test-2" element={<ThreeDTest2 key="tiles3d" />} />
            <Route path="model-test-3" element={<ThreeDTest2 key="tiles3d-svf" variant="svf" />} />
            {/* 공정·공사비(4D/5D): 3차 뷰어 + 하단 도크(공정표·차트·5D 내역·물량·연결). docs/IPS_4D5D.md */}
            {/* Autodesk 뷰어 현장('aps')은 예전 4D 화면. 화면 상태는 이 화면 안에만(다른 메뉴로 새지 않음). */}
            <Route path="4d5d" element={<FourDFiveDRoute />} />
            <Route path="lab" element={<LabModel />} />
            {/* 장비 운용(시험, D57) — 통합모델 위에서 크레인 자리·하중·간섭 검토. */}
            <Route path="equip" element={<ModelRoute key="equip" purpose="equip" />} />
            {/* 안전·TBM(시험, D43) — 다국어 TBM 작성·게시 */}
            <Route path="tbm" element={<Tbm />} />
            {/* 예전 물량 산출(QTO, IFC 기반) — 메뉴에서 뺐고 주소로만(보관). 새 물량은 4D/5D 「물량」 탭. */}
            <Route path="quantities" element={<Quantities />} />
            <Route path="drawings" element={<Drawings />} />
            <Route path="docs" element={<DocumentManager />} />
            <Route path="members" element={<ProjectMembers />} />
          </Route>
          <Route
            path="/admin"
            element={
              <AdminOnly>
                <Admin />
              </AdminOnly>
            }
          />
          <Route
            path="/view/:fileId"
            element={
              <Protected>
                <FileViewer />
              </Protected>
            }
          />
          {/* U1 디자인 시스템 데모(토큰·공통 컴포넌트) — 데이터 접근 없음 */}
          <Route path="/styleguide" element={<StyleGuide />} />
          {/* TBM 근로자 화면(로그인 없음, D43) — 게시한 TBM 만 공개 코드로 */}
          <Route path="/tbm/:code" element={<TbmPublic />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </BrowserRouter>
    </AuthProvider>
  );
}
