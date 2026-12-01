import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { fDateTime, IMEI_STATUS } from '../lib/format';
import { Badge, Card, DataTable, PageHead, Pagination, Spinner } from '../components/ui';
import { ImeiVerify, type ImeiResult } from '../components/ImeiVerify';
import { HBars } from '../components/charts';

interface Check { id: string; imei: string; model: string | null; status: string; reason: string; protocol: string | null; provider: string; userName: string; createdAt: string }

export default function ImeiCheck() {
  const qc = useQueryClient();
  const [imei, setImei] = useState('');
  const [result, setResult] = useState<ImeiResult | null>(null);
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ['imei-checks', page], queryFn: () => api<{ total: number; items: Check[]; summary: Record<string, number> }>(`/api/imei/checks?page=${page}`), placeholderData: keepPreviousData });
  const sm = list.data?.summary ?? {};

  return (
    <>
      <PageHead title="Consulta IMEI" sub="Verifica restrição de roubo, furto ou extravio antes da compra." />
      <div className="grid gm">
        <Card title="Nova consulta">
          <ImeiVerify imei={imei} onImei={setImei} result={result} onResult={(r) => { setResult(r); void qc.invalidateQueries({ queryKey: ['imei-checks'] }); }} />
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
              { key: 'p', label: 'Protocolo', render: (k) => <><span className="mono">{k.protocol ?? '—'}</span>{k.provider === 'manual' && <span className="t2">base nacional</span>}{k.provider === 'mock' && <span className="t2">simulação</span>}</> },
              { key: 'u', label: 'Usuário', render: (k) => k.userName },
            ]}
          />
        )}
        {list.data && <Pagination page={page} pageSize={30} total={list.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}
