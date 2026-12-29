import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage, hiddenOnText, MenuDetail, plural, stampPrintLink } from '../api';
import { useCanEdit } from '../auth';
import { PageHeader, Screen } from '../components/Screen';
import { ChevronRight, DesignIcon, PencilIcon, PlusIcon, PrintIcon, ReorderIcon, ScreenIcon } from '../components/Icons';
import { ChipSection } from '../components/ChipSection';
import { Loading, LoadError } from '../components/QueryState';
import { NameSheet } from '../components/Sheet';
import { useToast } from '../components/Toast';
import { moved, MoveButtons } from '../components/Reorder';
import { LogoEditor } from '../components/LogoEditor';

export function MenuPage() {
  const menuId = useParams().menuId!;
  const queryKey = ['menu', menuId];
  const menu = useQuery({ queryKey, queryFn: () => api.menu(menuId) });
  const queryClient = useQueryClient();
  const toast = useToast();
  const [sheet, setSheet] = useState<'rename' | 'add' | null>(null);
  const [reordering, setReordering] = useState(false);
  const [savingDefaultBrewery, setSavingDefaultBrewery] = useState(false);
  // Readers can look at the menu and download it, nothing else
  const canEdit = useCanEdit();
  const breweries = useQuery({ queryKey: ['breweries'], queryFn: api.breweries, enabled: canEdit });

  const name = menu.data?.displayName ?? 'Menu';

  const move = async (from: number, to: number) => {
    const current = queryClient.getQueryData<MenuDetail>(queryKey);
    if (!current) return;
    const sections = moved(current.sections, from, to);
    queryClient.setQueryData<MenuDetail>(queryKey, { ...current, sections });
    try {
      await api.reorderSections(menuId, sections.map((s) => s.id));
    } catch (e) {
      queryClient.setQueryData(queryKey, current);
      toast(`Couldn't reorder: ${errorMessage(e)}`, 'error');
    }
  };

  const changeDefaultBrewery = async (breweryId: string | null) => {
    setSavingDefaultBrewery(true);
    try {
      await api.setMenuDefaultBrewery(menuId, breweryId);
      await queryClient.invalidateQueries({ queryKey });
      const brewery = breweries.data?.find((b) => b.id === breweryId);
      toast(brewery ? `${brewery.name} is now the default brewery` : 'No default brewery');
    } catch (e) {
      toast(`Couldn't save the default brewery: ${errorMessage(e)}`, 'error');
    } finally {
      setSavingDefaultBrewery(false);
    }
  };

  return (
    <Screen barTitle="Menu" parent="/" crumbs={[{ label: 'Menus', to: '/' }, { label: name, to: `/menus/${menuId}` }]}>
      <div className="page">
        {menu.isPending && <Loading />}
        {menu.isError && <LoadError error={menu.error} onRetry={() => menu.refetch()} />}
        {menu.data && (
          <>
            <PageHeader eyebrow="Menu" title={menu.data.displayName} mono={menu.data.internalName} />

            <div className="chip-sections">
              {canEdit && (
                <ChipSection title="Menu management">
                  <button type="button" className="chip" onClick={() => setSheet('rename')}>
                    <PencilIcon />Rename
                  </button>
                  {menu.data.sections.length > 1 && (
                    <button type="button" className={`chip${reordering ? ' chip-on' : ''}`} aria-pressed={reordering} onClick={() => setReordering((r) => !r)}>
                      <ReorderIcon />{reordering ? 'Done' : 'Reorder'}
                    </button>
                  )}
                </ChipSection>
              )}
              <ChipSection title="Print menu">
                {canEdit && (
                  <Link className="chip" to={`/menus/${menuId}/design/print`}>
                    <DesignIcon />Design print menu
                  </Link>
                )}
                <a className="chip" href={`/menus/${menuId}?format=print`} target="_blank" rel="noopener" onClick={(e) => stampPrintLink(e, menuId)}>
                  <PrintIcon />Print menu (PDF)
                </a>
              </ChipSection>
              {(canEdit || menu.data.hasLogo) && (
                <ChipSection title="Digital menu">
                  {canEdit && (
                    <Link className="chip" to={`/menus/${menuId}/design/board`}>
                      <DesignIcon />Design menu board
                    </Link>
                  )}
                  {menu.data.hasLogo && (
                    <a className="chip" href={`/menus/${menuId}?format=digital`} target="_blank" rel="noopener">
                      <ScreenIcon />Menu board images
                    </a>
                  )}
                </ChipSection>
              )}
            </div>

            {canEdit && (
              <>
                <LogoEditor
                  label="Menu logo"
                  logo={menu.data.logo}
                  hint="Shown on the print view, menu board images and website widget"
                  removeWarning="The print view and website widget will show no logo, and the menu board images won't be available until you upload a new one."
                  onUpload={async (logo) => {
                    await api.setMenuLogo(menuId, logo);
                    await queryClient.invalidateQueries({ queryKey });
                    toast('Menu logo updated');
                  }}
                  onRemove={async () => {
                    await api.removeMenuLogo(menuId);
                    await queryClient.invalidateQueries({ queryKey });
                    toast('Menu logo removed');
                  }}
                />

                <section className="panel stack-sm" aria-label="Default brewery">
                  <label className="field-label">
                    Default brewery
                    <select
                      className="field"
                      value={menu.data.defaultBreweryId ?? ''}
                      disabled={savingDefaultBrewery || breweries.isPending}
                      onChange={(e) => changeDefaultBrewery(e.target.value || null)}
                    >
                      <option value="">None — name every brewery</option>
                      {breweries.data?.map((brewery) => (
                        <option key={brewery.id} value={brewery.id}>{brewery.name}</option>
                      ))}
                    </select>
                  </label>
                  <div className="muted-sm">
                    {breweries.isError
                      ? "Couldn't load your breweries to choose from."
                      : "Its name is left off the print view and menu board. Other breweries are still named."}
                  </div>
                </section>
              </>
            )}

            <div className="section-head">
              <h2>Sections</h2>
              <span className="muted-sm">
                {reordering ? 'Use the arrows to reorder' : `${plural(menu.data.sections.length, 'section')}`}
              </span>
            </div>

            <div className="stack-sm">
              {menu.data.sections.length === 0 && (
                <div className="empty">
                  <strong>No sections yet</strong>
                  {canEdit ? 'Sections group what\'s pouring, like "Drafts" or "Guest Taps".' : 'Nothing has been added to this menu.'}
                </div>
              )}
              {menu.data.sections.map((section, index) =>
                reordering && canEdit ? (
                  <div key={section.id} className="card card-static">
                    <div className="card-main">
                      <div className="card-title">{section.displayName}</div>
                      <div className="card-meta">{plural(section.itemCount, 'item')}</div>
                    </div>
                    <MoveButtons label={section.displayName} index={index} count={menu.data.sections.length} onMove={move} />
                  </div>
                ) : !canEdit ? (
                  <div key={section.id} className="card">
                    <div className="card-main">
                      <div className="card-title-row">
                        <span className="card-title">{section.displayName}</span>
                        <span className="count-pill">{section.itemCount - section.inactiveCount}</span>
                      </div>
                      <div className="card-meta">{section.itemNames.join(', ') || 'Nothing on right now'}</div>
                    </div>
                  </div>
                ) : (
                  <Link key={section.id} to={`/menus/${menuId}/sections/${section.id}`} className="card">
                    <div className="card-main">
                      <div className="card-title-row">
                        <span className="card-title">{section.displayName}</span>
                        <span className="count-pill">{section.itemCount}</span>
                      </div>
                      <div className="card-meta truncate">
                        {section.itemCount === 0
                          ? 'Empty — tap to add items'
                          : [section.itemNames.join(', '), section.inactiveCount ? `${section.inactiveCount} inactive` : '']
                              .filter(Boolean)
                              .join(' · ')}
                      </div>
                      {section.hiddenOn.length > 0 && <div className="card-meta hidden-note">{hiddenOnText(section.hiddenOn)}</div>}
                    </div>
                    <span className="card-chevron"><ChevronRight /></span>
                  </Link>
                ),
              )}
            </div>

            {canEdit && !reordering && (
              <button type="button" className="btn-dashed" onClick={() => setSheet('add')}>
                <PlusIcon />Add section
              </button>
            )}
          </>
        )}
      </div>

      {sheet === 'rename' && menu.data && (
        <NameSheet
          title="Rename menu"
          label="Menu name"
          initialValue={menu.data.displayName}
          submitLabel="Save name"
          onClose={() => setSheet(null)}
          onSubmit={async (newName) => {
            await api.renameMenu(menuId, newName);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey }),
              queryClient.invalidateQueries({ queryKey: ['menus'] }),
            ]);
            setSheet(null);
            toast('Menu renamed');
          }}
        />
      )}
      {sheet === 'add' && (
        <NameSheet
          title="Add section"
          eyebrow={name}
          label="Section name"
          placeholder="e.g. Guest Taps"
          submitLabel="Add section"
          onClose={() => setSheet(null)}
          onSubmit={async (sectionName) => {
            await api.createSection(menuId, sectionName);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey }),
              queryClient.invalidateQueries({ queryKey: ['menus'] }),
            ]);
            setSheet(null);
            toast(`Added ${sectionName}`);
          }}
        />
      )}
    </Screen>
  );
}
