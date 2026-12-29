import { NavLink, useParams } from 'react-router-dom';
import { useProjectRole } from '../auth/useProjectRole';
import { Icon } from './icons/Icon';
import { groupMenus, menusGrouped, useProjectMenus, visibleMenus, type ProjectMenu } from '../lib/projectMenus';

/** Left module rail for the project portal (PMIS-style navigation).
 *  U-Shell: 라이트 톤 + 커스텀 도메인 아이콘(레드닷·currentColor). 활성 항목은
 *  aria-current="page" + brand 강조. collapse 시 라벨은 CSS 로 숨김(aria-label 유지).
 *  메뉴 목록은 현장별 설정(0042 enabled_menus)을 따른다 — 설정이 없으면 전체.
 *  시험 현장은 네 묶음(오늘·모델·공무·자료·관리)으로 나눠 보인다(D50). */
export function ProjectNav() {
  const { projectId = '' } = useParams();
  const { canManage } = useProjectRole(projectId);
  const { enabled, ready } = useProjectMenus(projectId);
  const base = `/project/${projectId}`;
  const items = ready ? visibleMenus(enabled, canManage) : [];

  const link = (it: ProjectMenu) => {
    const to = it.path ? `${base}/${it.path}` : base;
    return (
      <NavLink
        key={it.key}
        to={to}
        end={!it.path}
        title={it.label}
        aria-label={it.label}
        className={({ isActive }) => `nav-item${isActive ? ' is-active' : ''}`}
      >
        {({ isActive }) => (
          <>
            <span className="nav-item__ico" aria-hidden>
              <Icon name={it.icon} size={20} />
            </span>
            <span className="nav-item__label">{it.label}</span>
            {isActive && <span className="sr-only">(현재 페이지)</span>}
          </>
        )}
      </NavLink>
    );
  };

  if (menusGrouped(enabled)) {
    return (
      <nav className="app-sidebar app-sidebar--grouped" aria-label="메인 네비게이션">
        {groupMenus(items).map((g) => (
          <div key={g.key} className="nav-group" role="group" aria-labelledby={`nav-group-${g.key}`}>
            <p className="nav-group__label" id={`nav-group-${g.key}`}>{g.label}</p>
            {g.items.map(link)}
          </div>
        ))}
      </nav>
    );
  }
  return (
    <nav className="app-sidebar" aria-label="메인 네비게이션">
      {items.map(link)}
    </nav>
  );
}
