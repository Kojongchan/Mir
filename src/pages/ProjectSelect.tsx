import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { EmptyState } from '../components/EmptyState';
import { UiIcon } from '../components/icons/UiIcon';
import { listProjects, type Project } from '../lib/api';
import { useAuth } from '../auth/AuthProvider';
import { ThemeToggle } from '../components/ThemeToggle';
import { BrandLogo } from '../components/BrandLogo';

export function ProjectSelect() {
  const navigate = useNavigate();
  const location = useLocation();
  const { profile, signOut } = useAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 상단바 '프로젝트 변경'으로 온 경우엔 목록을 그대로 보여 준다.
  const picking = Boolean((location.state as { pick?: boolean } | null)?.pick);

  useEffect(() => {
    listProjects()
      .then(setProjects)
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  // 배정된 현장이 하나뿐이면 고르는 화면 없이 바로 들어간다(시스템 관리자는 콘솔 때문에 목록 유지).
  useEffect(() => {
    if (loading || picking || !profile || profile.is_admin || projects.length !== 1) return;
    navigate(`/project/${projects[0].id}`, { replace: true });
  }, [loading, picking, profile, projects, navigate]);

  return (
    <div className="auth-screen">
      <div className="auth-card wide">
        <div className="select-head">
          <div>
            <div className="auth-brand small"><BrandLogo size="md" /></div>
            <p className="muted">{profile?.full_name ?? profile?.username} 님, 프로젝트를 선택하세요</p>
          </div>
          <div className="select-head-actions">
            <ThemeToggle />
            {profile?.is_admin && (
              <button onClick={() => navigate('/admin')}>관리자 콘솔</button>
            )}
            <button onClick={signOut}>로그아웃</button>
          </div>
        </div>

        {loading && (
          <div aria-busy="true" aria-live="polite">
            <span className="sr-only">불러오는 중…</span>
            <div className="skeleton skeleton--block" style={{ height: 56, marginBottom: 8 }} />
            <div className="skeleton skeleton--block" style={{ height: 56 }} />
          </div>
        )}
        {error && <div className="auth-error">{error}</div>}
        {!loading && !error && projects.length === 0 && (
          <EmptyState icon={<UiIcon name="folder" size={26} />} title="접근 가능한 프로젝트가 없습니다" desc="관리자에게 문의하세요." />
        )}

        <ul className="project-list">
          {projects.map((p) => (
            <li key={p.id}>
              <button className="project-item" onClick={() => navigate(`/project/${p.id}`)}>
                <span className="project-name">{p.name}</span>
                {p.code && <span className="project-code">{p.code}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
