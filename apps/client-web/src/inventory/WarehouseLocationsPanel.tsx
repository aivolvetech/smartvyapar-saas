import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WarehouseDto, WarehouseLocationDto, WarehouseLocationType } from '@sv/shared-types';
import {
  RecordDetail,
  RecordList,
  WorkspacePageHeader,
  RecordFormLayout,
  type ListRecord
} from '@sv/ui';
import {
  AccessBlockedNotice,
  formGridStyle,
  isAccessDeniedMessage,
  type MasterDataApiClient
} from '../master-data/masterDataShared.js';

export function WarehouseLocationsPanel({
  api,
  tenantId,
  warehouses,
  onMessage
}: {
  api: MasterDataApiClient;
  tenantId: string;
  warehouses: WarehouseDto[];
  onMessage: (text: string, type: 'success' | 'error') => void;
}) {
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  const [loading, setLoading] = useState(true);
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const [locations, setLocations] = useState<WarehouseLocationDto[]>([]);
  const [loadedWarehouses, setLoadedWarehouses] = useState<WarehouseDto[]>(warehouses);
  const [selectedId, setSelectedId] = useState('');
  const [view, setView] = useState<'list' | 'create' | 'detail'>('list');
  const [warehouseFilter, setWarehouseFilter] = useState('');

  // Create form
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [zone, setZone] = useState('Z1');
  const [rack, setRack] = useState('R1');
  const [bin, setBin] = useState('B1');
  const [locationType, setLocationType] = useState<WarehouseLocationType>('AVAILABLE');
  const [isDefault, setIsDefault] = useState(false);

  useEffect(() => {
    if (warehouses.length > 0) {
      setLoadedWarehouses(warehouses);
    } else {
      void api
        .listWarehouses(tenantId)
        .then(setLoadedWarehouses)
        .catch(() => undefined);
    }
  }, [api, tenantId, warehouses]);

  useEffect(() => {
    if (!warehouseId && loadedWarehouses.length > 0) {
      setWarehouseId(loadedWarehouses[0]!.id);
    }
  }, [loadedWarehouses, warehouseId]);

  const loadLocations = useCallback(async () => {
    setLoading(true);
    setBlockedError(null);
    try {
      const rows = await api.listWarehouseLocations(tenantId, {
        warehouseId: warehouseFilter || undefined
      });
      setLocations(rows);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isAccessDeniedMessage(msg)) setBlockedError(msg);
      else onMessageRef.current(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, warehouseFilter]);

  useEffect(() => {
    void loadLocations();
  }, [loadLocations]);

  const listItems: ListRecord[] = useMemo(
    () =>
      locations.map((l) => ({
        id: l.id,
        name: `${l.warehouse_code || ''} · ${l.code} — ${l.name}`,
        status: `${l.location_type}${l.is_default ? ' · DEFAULT' : ''}${l.active ? '' : ' · INACTIVE'}`
      })),
    [locations]
  );

  const selected = useMemo(
    () => locations.find((l) => l.id === selectedId) ?? null,
    [locations, selectedId]
  );

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await api.createWarehouseLocation(tenantId, {
        warehouseId,
        code,
        name,
        zone,
        rack,
        bin,
        locationType,
        isDefault: locationType === 'AVAILABLE' ? isDefault : false
      });
      onMessageRef.current(`Storage location ${created.code} created.`, 'success');
      setCode('');
      setName('');
      setIsDefault(false);
      await loadLocations();
      setSelectedId(created.id);
      setView('detail');
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleToggleActive(loc: WarehouseLocationDto) {
    try {
      await api.updateWarehouseLocation(tenantId, loc.id, {
        active: !loc.active,
        version: loc.version
      });
      onMessageRef.current(
        `Location ${loc.code} ${loc.active ? 'deactivated' : 'activated'}.`,
        'success'
      );
      await loadLocations();
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleMakeDefault(loc: WarehouseLocationDto) {
    try {
      await api.updateWarehouseLocation(tenantId, loc.id, {
        isDefault: true,
        version: loc.version
      });
      onMessageRef.current(`Location ${loc.code} set as warehouse default.`, 'success');
      await loadLocations();
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  if (blockedError) {
    return <AccessBlockedNotice moduleTitle="Warehouse & Storage Locations" error={blockedError} />;
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {view === 'list' && (
        <section className="panel">
          <WorkspacePageHeader
            title="Storage Locations"
            actions={
              <button type="button" className="primary" onClick={() => setView('create')}>
                + New Location
              </button>
            }
          />
          <div className="sv-filter-grid">
            <label>
              Warehouse
              <select value={warehouseFilter} onChange={(e) => setWarehouseFilter(e.target.value)}>
                <option value="">All Warehouses</option>
                {loadedWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <RecordList
            records={listItems}
            loading={loading}
            showSelection={false}
            onOpen={(item) => {
              setSelectedId(item.id);
              setView('detail');
            }}
          />
          {!loading && locations.length === 0 && (
            <p className="muted">No locations configured yet.</p>
          )}
        </section>
      )}
      {view === 'create' && (
        <>
          <button type="button" className="sv-back-link" onClick={() => setView('list')}>
            ← Back to list
          </button>
          <RecordFormLayout label="New Location" title="New Location">
            <form onSubmit={handleCreate} style={formGridStyle}>
              <label>
                Warehouse
                <select
                  required
                  value={warehouseId}
                  onChange={(e) => setWarehouseId(e.target.value)}
                >
                  <option value="">Select warehouse…</option>
                  {loadedWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Location Code
                <input
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="e.g. A1-R01-B02"
                />
              </label>
              <label>
                Location Name
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Cold Rack B2"
                />
              </label>
              <label>
                Location Type
                <select
                  value={locationType}
                  onChange={(e) => setLocationType(e.target.value as WarehouseLocationType)}
                >
                  <option value="AVAILABLE">AVAILABLE (Sellable)</option>
                  <option value="RESTRICTED">RESTRICTED</option>
                  <option value="DAMAGED">DAMAGED</option>
                  <option value="EXPIRED">EXPIRED</option>
                  <option value="QUARANTINE">QUARANTINE</option>
                </select>
              </label>
              <label>
                Zone
                <input value={zone} onChange={(e) => setZone(e.target.value)} />
              </label>
              <label>
                Rack
                <input value={rack} onChange={(e) => setRack(e.target.value)} />
              </label>
              <label>
                Bin
                <input value={bin} onChange={(e) => setBin(e.target.value)} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 22 }}>
                <input
                  type="checkbox"
                  disabled={locationType !== 'AVAILABLE'}
                  checked={locationType === 'AVAILABLE' && isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                Default Available Bin
              </label>
              <div style={{ alignSelf: 'end' }}>
                <button type="submit" className="primary">
                  Create Location
                </button>
              </div>
            </form>
          </RecordFormLayout>
        </>
      )}
      {view === 'detail' && (
        <div className="sv-detail-view">
          <button type="button" className="sv-back-link" onClick={() => setView('list')}>
            ← Back to Storage Locations
          </button>
          {selected?.id === selectedId ? (
            <RecordDetail
              title={`${selected.code} — ${selected.name}`}
              highlights={[
                {
                  label: 'Warehouse',
                  value: `${selected.warehouse_code || ''} — ${selected.warehouse_name || ''}`
                },
                { label: 'Type', value: selected.location_type },
                { label: 'Default', value: selected.is_default ? 'Yes' : 'No' },
                { label: 'Status', value: selected.active ? 'ACTIVE' : 'INACTIVE' }
              ]}
              fields={{
                Zone: selected.zone || '—',
                Rack: selected.rack || '—',
                Bin: selected.bin || '—',
                Version: String(selected.version)
              }}
              actions={
                <div className="actions">
                  {selected.location_type === 'AVAILABLE' &&
                    selected.active &&
                    !selected.is_default && (
                      <button type="button" onClick={() => void handleMakeDefault(selected)}>
                        Set Default
                      </button>
                    )}
                  <button type="button" onClick={() => void handleToggleActive(selected)}>
                    {selected.active ? 'Deactivate' : 'Activate'}
                  </button>
                </div>
              }
            />
          ) : (
            <section className="panel">
              <p className="muted">Select a storage location to inspect or update.</p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
