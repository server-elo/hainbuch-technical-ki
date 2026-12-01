// Cross-device custom CNC machine profile sync client (/api/machines)
import { apiJson } from './apiClient';
import type { MachineProfile } from '../components/MachineSelector';

export async function fetchRemoteMachines(): Promise<MachineProfile[]> {
  const data = await apiJson<{ machines?: MachineProfile[] }>('/api/machines', {
    method: 'GET',
    timeoutMs: 10_000,
  });
  return Array.isArray(data?.machines) ? data.machines : [];
}

export async function saveRemoteMachine(machine: MachineProfile): Promise<MachineProfile | null> {
  const data = await apiJson<{ machine?: MachineProfile }>('/api/machines', {
    method: 'POST',
    timeoutMs: 10_000,
    body: JSON.stringify({
      id: machine.id,
      name: machine.name,
      type: machine.type,
      spindle: machine.spindle,
      drawtube: machine.drawtube,
      table: machine.table,
    }),
  });
  return data?.machine || null;
}

export async function deleteRemoteMachine(id: string): Promise<boolean> {
  const data = await apiJson<{ ok?: boolean }>(`/api/machines/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    timeoutMs: 10_000,
  });
  return Boolean(data?.ok);
}
