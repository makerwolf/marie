import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';
import { ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Field, TextField } from '../../ui/Field';

export type Vehicle = CommandOutput<'vehicle.list'>['vehicles'][number];
export const VEHICLE_KINDS = ['passenger_car', 'zero_emission', 'light_truck', 'motorcycle'] as const;

/** After any change of the vehicles: the list, and every answer of the import (its proposals follow the vehicles). */
export function useRefreshVehicles() {
  const client = useQueryClient();
  return (): Promise<void> =>
    client.invalidateQueries({
      predicate: (query) => query.queryKey[0] === 'command' && typeof query.queryKey[1] === 'string' && (query.queryKey[1] === 'vehicle.list' || query.queryKey[1].startsWith('import_draft.')),
    });
}

function VehicleForm({ vehicle, onClose, onChanged }: { vehicle: Vehicle | undefined; onClose: () => void; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshVehicles();
  const [name, setName] = useState(vehicle?.name ?? '');
  const [kind, setKind] = useState<Vehicle['kind']>(vehicle?.kind ?? 'passenger_car');
  const [costText, setCostText] = useState(vehicle?.acquisitionCostGross == null ? '' : minorToInput(vehicle.acquisitionCostGross, locale));
  const [fromText, setFromText] = useState(vehicle === undefined ? '' : isoToInput(vehicle.from));
  const [untilText, setUntilText] = useState(vehicle?.until == null ? '' : isoToInput(vehicle.until));
  const [showMissing, setShowMissing] = useState(false);
  const from = parseDateText(fromText);
  const until = parseDateText(untilText);
  const untilValid = until.ok || until.code === 'empty';
  // The cost is asked for a zero-emission vehicle only (the limits are for it); a stated cost of another kind is kept as it is.
  const cost = parseMoneyText(costText);
  const costEmpty = !cost.ok && cost.code === 'empty';
  const costValid = kind !== 'zero_emission' || costEmpty || (cost.ok && cost.minor > 0);
  const costError = costValid ? undefined : cost.ok ? t('vehicles.cost.positive') : cost.code === 'ambiguous' ? t('vehicles.cost.ambiguous') : t('vehicles.cost.invalid');

  const save = useMutation({
    mutationFn: () => {
      const fromIso = from.ok ? from.iso : '';
      const untilIso = until.ok ? until.iso : null;
      const costValue = kind !== 'zero_emission' ? (vehicle?.acquisitionCostGross ?? null) : cost.ok ? cost.minor : null;
      return vehicle === undefined
        ? callCommand('vehicle.create', { name: name.trim(), kind, acquisitionCostGross: costValue, from: fromIso, until: untilIso })
        : callCommand('vehicle.update', { id: vehicle.id, name: name.trim(), kind, acquisitionCostGross: costValue, from: fromIso, until: untilIso });
    },
    onSuccess: async () => {
      await refresh();
      onChanged();
      onClose();
    },
    onError: async () => {
      await refresh();
    },
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (name.trim() === '' || !from.ok || !untilValid || !costValid) return;
    save.mutate();
  };

  return (
    <form className="stack" onSubmit={submit} noValidate data-testid="vehicle-form">
      <h3 className="h4">{vehicle === undefined ? t('vehicles.new') : t('vehicles.edit', { name: vehicle.name })}</h3>
      {save.error !== null && <ErrorNotice error={save.error} />}
      <TextField label={t('vehicles.name')} hint={t('vehicles.name.hint')} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" required error={showMissing && name.trim() === '' ? t('form.required') : undefined} />
      <Field label={t('vehicles.kind')}>
        {(aria) => (
          <select className="select" {...aria} value={kind} onChange={(event) => setKind(event.target.value as Vehicle['kind'])}>
            {VEHICLE_KINDS.map((option) => (
              <option key={option} value={option}>
                {t(`vehicles.kind.${option}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
      {kind === 'zero_emission' && (
        <TextField label={t('vehicles.cost')} hint={t('vehicles.cost.hint')} value={costText} onChange={(event) => setCostText(event.target.value)} inputMode="decimal" autoComplete="off" error={costError} />
      )}
      <DateField label={t('vehicles.from')} text={fromText} onTextChange={setFromText} required error={showMissing && !from.ok && from.code === 'empty' ? t('form.required') : undefined} />
      <DateField label={t('vehicles.until')} text={untilText} onTextChange={setUntilText} hint={t('vehicles.until.hint')} />
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {t('common.save')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function VehicleRow({ vehicle, canWrite, onEdit, onChanged }: { vehicle: Vehicle; canWrite: boolean; onEdit: () => void; onChanged: () => void }) {
  const { t, date } = useI18n();
  const refresh = useRefreshVehicles();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => callCommand('vehicle.delete', { id: vehicle.id }),
    onSuccess: async () => {
      await refresh();
      onChanged();
    },
    onError: async () => {
      await refresh();
    },
  });
  return (
    <li className="stack-sm" data-testid="vehicle-row">
      <div className="cluster">
        <strong>{vehicle.name}</strong>
        <span className="muted">{t(`vehicles.kind.${vehicle.kind}`)}</span>
        <span className="muted">{vehicle.until === null ? t('vehicles.inUse', { from: date(vehicle.from) }) : t('vehicles.period', { from: date(vehicle.from), until: date(vehicle.until) })}</span>
        {canWrite && !confirming && (
          <>
            <button type="button" className="btn btn-sm" onClick={onEdit} aria-label={t('vehicles.editLabel', { name: vehicle.name })}>
              {t('vehicles.editButton')}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setConfirming(true)} aria-label={t('vehicles.deleteLabel', { name: vehicle.name })}>
              {t('vehicles.delete')}
            </button>
          </>
        )}
      </div>
      {vehicle.costBand !== null && <p className="muted" data-testid="vehicle-cost-band">{t(`vehicles.costBand.${vehicle.costBand}`)}</p>}
      {confirming && (
        <div className="stack-sm" role="group" aria-label={t('vehicles.deleteLabel', { name: vehicle.name })}>
          <p>{t('vehicles.delete.confirm', { name: vehicle.name })}</p>
          <div className="cluster">
            <button type="button" className="btn btn-danger btn-sm" disabled={remove.isPending} onClick={() => remove.mutate()} data-testid="vehicle-delete-yes">
              {t('vehicles.delete.yes')}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
      {remove.error !== null && <ErrorNotice error={remove.error} />}
    </li>
  );
}

/**
 * The vehicles of the organization as a plain list with add, change and delete in place (ADR-0038, section 8). One component for the settings page and for
 * the question on the account mapping of the import; `onChanged` runs after every change that was saved.
 */
export function VehiclesEditor({ onChanged = () => undefined }: { onChanged?: () => void }) {
  const { t } = useI18n();
  const canWrite = useCan('ledger:write');
  const read = useCommandQuery('vehicle.list', {}, { staleTime: 0 });
  const [editing, setEditing] = useState<Vehicle | 'new' | undefined>(undefined);
  const vehicles = read.data?.vehicles ?? [];
  return (
    <div className="stack" data-testid="vehicles-editor">
      {read.isError && <ErrorNotice error={read.error} />}
      {read.data === undefined && !read.isError && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {read.data !== undefined && vehicles.length === 0 && <p className="muted">{t('vehicles.empty')}</p>}
      {vehicles.length > 0 && (
        <ul className="stack-sm" aria-label={t('vehicles.list')}>
          {vehicles.map((vehicle) => (
            <VehicleRow key={`${vehicle.id}-${vehicle.name}-${vehicle.kind}-${vehicle.from}-${vehicle.until ?? ''}`} vehicle={vehicle} canWrite={canWrite} onEdit={() => setEditing(vehicle)} onChanged={onChanged} />
          ))}
        </ul>
      )}
      {editing !== undefined && <VehicleForm key={editing === 'new' ? 'new' : editing.id} vehicle={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} onChanged={onChanged} />}
      {canWrite && editing === undefined && (
        <p>
          <button type="button" className="btn" onClick={() => setEditing('new')} data-testid="vehicle-new">
            {t('vehicles.new')}
          </button>
        </p>
      )}
    </div>
  );
}
