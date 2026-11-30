import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { digits, fDateTime, IMEI_STATUS } from '../lib/format';
import { Alert, Badge, Button, Card, DataTable, PageHead, Pagination, Spinner, useToast } from '../components/ui';
import { HBars } from '../components/charts';

interface Check { id: string; imei: string; model: string | null; status: string; reason: string; protocol: string | null; userName: string; createdAt: string }
interface Result { id: string; imei: string; status: string; reason: string; protocol: string | null; checkedAt: string }

export default function ImeiCheck() {
  const toast = useToast();
  const qc = useQueryClient();
  const [imei, setImei] = useState('');
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ['imei-checks', page], queryFn: () => api<{ total: number; items: Check[]; summary: Record<string, number> }>(`/api/imei/checks?page=${page}`), placeholderData: keepPreviousData });
  const check = useMutation({
    mutationFn: () => api<Result>('/api/imei/check', { body: { imei } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['imei-checks'] }),
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Falha na consulta', true),
  });
  const r = check.data;
  const sm = list.data?.summary ?? {};

  return (
    <>
      <PageHead title="Consulta IMEI" sub="Verifica restrição de roubo, furto ou extravio antes da compra." />
      <div className="grid gm">
        <Card title="Nova consulta">
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (imei.length === 15) check.mutate(); }}>
            <input className="input" inputMode="numeric" maxLength={15} placeholder="15 dígitos do IMEI" aria-label="IMEI" value={imei} onChange={(e) => setImei(digits(e.target.value).slice(0, 15))} />
            <Button type="submit" variant="primary" icon="shield" loading={check.isPending} disabled={imei.length !== 15}>Consultar</Button>
          </form>
          {r?.status === 'REGULAR' && <Alert tone="ok" icon="shield" title="Sem restrição">Protocolo {r.protocol} · {fDateTime(r.checkedAt)}</Alert>}
          {r?.status === 'BLOCKED' && <Alert tone="bad" icon="alert" title={`Restrição: ${r.reason}`}>Protocolo {r.protocol}. Não compre este aparelho.</Alert>}
          {r && (r.status === 'INVALID' || r.status === 'UNAVAILABLE') && <Alert tone="warn" icon="alert" title={r.reason} />}
          <p className="hint">Cada consulta fica registrada com data, usuário e protocolo, e é anexada ao contrato quando a compra é feita.</p>
        </Card>
        <Card title="Resumo">
          <HBars rows={[{ label: 'Regulares', value: sm.REGULAR ?? 0 }, { label: 'Bloqueados', value: sm.BLOCKED ?? 0 }, { label: 'Inválidos', value: sm.INVALID ?? 0 }, { label: 'Indisponíveis', value: sm.UNAVAILABLE ?? 0 }]} />
        </Card>
      </div>
      <Card title="Histórico" className="mt">
        {list.isLoading ? <Spinner /> : (
          <DataTable
            rows={list.data?.items ?? []}
            columns={[
              { key: 'd', label: 'Data', render: (k) => fDateTime(k.createdAt) },
              { key: 'i', label: 'IMEI', render: (k) => <span className="mono">{k.imei}</span> },
              { key: 'r', label: 'Resultado', render: (k) => <Badge tone={IMEI_STATUS[k.status]?.tone}>{IMEI_STATUS[k.status]?.label}</Badge> },
              { key: 'm', label: 'Motivo', render: (k) => k.reason },
              { key: 'p', label: 'Protocolo', render: (k) => <span className="mono">{k.protocol ?? '—'}</span> },
              { key: 'u', label: 'Usuário', render: (k) => k.userName },
            ]}
          />
        )}
        {list.data && <Pagination page={page} pageSize={30} total={list.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}
