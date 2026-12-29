import { useEffect } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { useProjectRole } from '../auth/useProjectRole';
import type { Device } from '../lib/device';
import { groupMenus, menusGrouped, splitMenus, useProjectMenus, visibleMenus, type ProjectMenu } from '../lib/projectMenus';
import { Icon } from './icons/Icon';
import { UiIcon } from './icons/UiIcon';

/**
 * 휴대폰·태블릿 메뉴 서랍(D45) — 위쪽은 이 기기에서 쓰는 화면(3D, 태블릿은 공정 시뮬레이션까지), 아래는 PC 용 메뉴.
 * PC 용도 막지는 않는다(알림·링크로 들어오거나 급히 볼 때).
 */
export function FieldMenu({ device, onClose }: { device: Device; onClose: () => void }) {
  const { projectId = '' } = useParams();
  const { canManage } = useProjectRole(projectId);
  const { enabled, ready } = useProjectMenus(projectId);
  const base = `/project/${projectId}`;
  const { main, rest } = splitMenus(ready ? visibleMenus(enabled, canManage) : [], device);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const item = (m: ProjectMenu) => (
    <NavLink key={m.key} to={m.path ? `${base}/${m.path}` : base} end={!m.path} state={{ menu: true }} onClick={onClose}
      className={({ isActive }) => `field-menu__item${isActive ? ' is-active' : ''}`}>
      <Icon name={m.icon} size={20} />
      <span>{m.key === 'viewer' && device === 'tablet' ? '공정 시뮬레이션 (4D/5D)' : m.label}</span>
    </NavLink>
  );

  return (
    <div className="field-menu__back" onClick={onClose}>
      <nav className="field-menu" aria-label="메뉴" onClick={(e) => e.stopPropagation()}>
        <div className="field-menu__head">
          <strong>메뉴</strong>
          <button type="button" className="ic-only" onClick={onClose} aria-label="메뉴 닫기"><UiIcon name="x" size={18} /></button>
        </div>
        {main.map(item)}
        {rest.length > 0 && (
          <>
            <p className="field-menu__label">PC 화면 <span className="muted">입력·표가 많아 PC 에서 보기 좋습니다</span></p>
            {menusGrouped(enabled) ? groupMenus(rest).map((g) => (
              <div key={g.key} role="group" aria-label={g.label}>
                <p className="nav-group__label">{g.label}</p>
                {g.items.map(item)}
              </div>
            )) : rest.map(item)}
          </>
        )}
      </nav>
    </div>
  );
}
