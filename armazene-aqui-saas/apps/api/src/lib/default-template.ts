/** Modelo inicial criado para cada loja. Revisar com o jurídico antes de usar. */
export const DEFAULT_TEMPLATE_NAME = 'Compra de seminovo (padrão)';

export const DEFAULT_TEMPLATE_BODY = `CONTRATO DE COMPRA E VENDA DE APARELHO CELULAR USADO
Contrato nº {{numero_contrato}}

COMPRADOR(A): {{loja_razao}}, inscrito(a) no {{loja_documento}}, com endereço em {{loja_endereco}}.

VENDEDOR(A): {{vendedor_nome}}, inscrito(a) no CPF sob o nº {{vendedor_cpf}}, RG nº {{vendedor_rg}}, residente em {{vendedor_endereco}}, telefone {{vendedor_telefone}}.

CLÁUSULA 1ª – DO OBJETO
O(A) VENDEDOR(A) vende ao(à) COMPRADOR(A) o aparelho celular marca {{aparelho_marca}}, modelo {{aparelho_modelo}}, {{aparelho_capacidade}}, cor {{aparelho_cor}}, IMEI {{aparelho_imei}}, saúde da bateria {{aparelho_bateria}}, em estado de conservação "{{aparelho_condicao}}", acompanhado de: {{aparelho_acessorios}}.

CLÁUSULA 2ª – DO PREÇO E PAGAMENTO
O preço certo e ajustado é de {{valor}}, pago neste ato via {{forma_pagamento}}, dando o(a) VENDEDOR(A) plena e geral quitação.

CLÁUSULA 3ª – DA PROCEDÊNCIA
O(A) VENDEDOR(A) declara, sob as penas da lei, ser o(a) legítimo(a) proprietário(a) do aparelho, que este não é produto de furto, roubo ou qualquer ato ilícito e que não está alienado nem gravado com ônus. Na data deste contrato o IMEI foi consultado na base de aparelhos impedidos, com resultado: {{status_imei}} (protocolo {{protocolo_consulta}}).

CLÁUSULA 4ª – DA DESVINCULAÇÃO DE CONTAS
O(A) VENDEDOR(A) declara ter desvinculado o aparelho de {{conta_vinculada}}, e apagado seus dados pessoais, entregando-o livre para uso.

CLÁUSULA 5ª – DA RESPONSABILIDADE
Constatada, a qualquer tempo, restrição ou origem ilícita do aparelho, o(a) VENDEDOR(A) responderá civil e criminalmente e restituirá integralmente o valor recebido, acrescido de perdas e danos.

CLÁUSULA 6ª – DOS DADOS PESSOAIS E DA BIOMETRIA
O(A) VENDEDOR(A) autoriza o tratamento de seus dados pessoais e de sua imagem facial exclusivamente para identificação, prevenção a fraudes e comprovação desta assinatura, nos termos da Lei nº 13.709/2018 (LGPD).

CLÁUSULA 7ª – DO FORO
Fica eleito o foro da comarca de {{loja_cidade}} para dirimir quaisquer dúvidas oriundas deste contrato.

{{loja_cidade}}, {{data}}.

Assinado eletronicamente por {{vendedor_nome}} mediante validação facial.`;

const DEFAULT_V2 = `CONTRATO DE COMPRA E VENDA DE APARELHO CELULAR USADO
Contrato nº {{numero_contrato}}

COMPRADORA: {{loja_razao}}, inscrita no CNPJ sob o nº {{loja_cnpj}}, com sede em {{loja_endereco}}.

VENDEDOR(A): {{vendedor_nome}}, inscrito(a) no CPF sob o nº {{vendedor_cpf}}, RG nº {{vendedor_rg}}, residente em {{vendedor_endereco}}, telefone {{vendedor_telefone}}.

CLÁUSULA 1ª – DO OBJETO
O(A) VENDEDOR(A) vende à COMPRADORA o aparelho celular marca {{aparelho_marca}}, modelo {{aparelho_modelo}}, {{aparelho_capacidade}}, cor {{aparelho_cor}}, IMEI {{aparelho_imei}}, saúde da bateria {{aparelho_bateria}}, em estado de conservação "{{aparelho_condicao}}", acompanhado de: {{aparelho_acessorios}}.

CLÁUSULA 2ª – DO PREÇO E PAGAMENTO
O preço certo e ajustado é de {{valor}}, pago neste ato via {{forma_pagamento}}, dando o(a) VENDEDOR(A) plena e geral quitação.

CLÁUSULA 3ª – DA PROCEDÊNCIA
O(A) VENDEDOR(A) declara, sob as penas da lei, ser o(a) legítimo(a) proprietário(a) do aparelho, que este não é produto de furto, roubo ou qualquer ato ilícito e que não está alienado nem gravado com ônus. Na data deste contrato o IMEI foi consultado na base de aparelhos impedidos, com resultado: {{status_imei}} (protocolo {{protocolo_consulta}}).

CLÁUSULA 4ª – DA DESVINCULAÇÃO DE CONTAS
O(A) VENDEDOR(A) declara ter desvinculado o aparelho de {{conta_vinculada}}, e apagado seus dados pessoais, entregando-o livre para uso.

CLÁUSULA 5ª – DA RESPONSABILIDADE
Constatada, a qualquer tempo, restrição ou origem ilícita do aparelho, o(a) VENDEDOR(A) responderá civil e criminalmente e restituirá integralmente o valor recebido, acrescido de perdas e danos.

CLÁUSULA 6ª – DOS DADOS PESSOAIS E DA BIOMETRIA
O(A) VENDEDOR(A) autoriza o tratamento de seus dados pessoais e de sua imagem facial exclusivamente para identificação, prevenção a fraudes e comprovação desta assinatura, nos termos da Lei nº 13.709/2018 (LGPD).

CLÁUSULA 7ª – DO FORO
Fica eleito o foro da comarca de {{loja_cidade}} para dirimir quaisquer dúvidas oriundas deste contrato.

{{loja_cidade}}, {{data}}.

Assinado eletronicamente por {{vendedor_nome}} mediante validação facial.`;

/** Versão anterior do modelo padrão (só iPhone). Lojas que não editaram o modelo recebem a versão nova. */
const DEFAULT_V1 = `CONTRATO DE COMPRA E VENDA DE APARELHO CELULAR USADO
Contrato nº {{numero_contrato}}

COMPRADORA: {{loja_razao}}, inscrita no CNPJ sob o nº {{loja_cnpj}}, com sede em {{loja_endereco}}.

VENDEDOR(A): {{vendedor_nome}}, inscrito(a) no CPF sob o nº {{vendedor_cpf}}, RG nº {{vendedor_rg}}, residente em {{vendedor_endereco}}, telefone {{vendedor_telefone}}.

CLÁUSULA 1ª – DO OBJETO
O(A) VENDEDOR(A) vende à COMPRADORA o aparelho {{aparelho_modelo}}, {{aparelho_capacidade}}, cor {{aparelho_cor}}, IMEI {{aparelho_imei}}, saúde da bateria {{aparelho_bateria}}, em estado de conservação "{{aparelho_condicao}}", acompanhado de: {{aparelho_acessorios}}.

CLÁUSULA 2ª – DO PREÇO E PAGAMENTO
O preço certo e ajustado é de {{valor}}, pago neste ato via {{forma_pagamento}}, dando o(a) VENDEDOR(A) plena e geral quitação.

CLÁUSULA 3ª – DA PROCEDÊNCIA
O(A) VENDEDOR(A) declara, sob as penas da lei, ser o(a) legítimo(a) proprietário(a) do aparelho, que este não é produto de furto, roubo ou qualquer ato ilícito e que não está alienado nem gravado com ônus. Na data deste contrato o IMEI foi consultado na base de aparelhos impedidos, com resultado: {{status_imei}} (protocolo {{protocolo_consulta}}).

CLÁUSULA 4ª – DA DESVINCULAÇÃO DE CONTAS
O(A) VENDEDOR(A) declara ter removido o aparelho de seu Apple ID, desativado o recurso "Buscar iPhone" e apagado seus dados pessoais, entregando-o livre para uso.

CLÁUSULA 5ª – DA RESPONSABILIDADE
Constatada, a qualquer tempo, restrição ou origem ilícita do aparelho, o(a) VENDEDOR(A) responderá civil e criminalmente e restituirá integralmente o valor recebido, acrescido de perdas e danos.

CLÁUSULA 6ª – DOS DADOS PESSOAIS E DA BIOMETRIA
O(A) VENDEDOR(A) autoriza o tratamento de seus dados pessoais e de sua imagem facial exclusivamente para identificação, prevenção a fraudes e comprovação desta assinatura, nos termos da Lei nº 13.709/2018 (LGPD).

CLÁUSULA 7ª – DO FORO
Fica eleito o foro da comarca de {{loja_cidade}} para dirimir quaisquer dúvidas oriundas deste contrato.

{{loja_cidade}}, {{data}}.

Assinado eletronicamente por {{vendedor_nome}} mediante validação facial.`;

export const CONSENT_TEXT =
  'Li e concordo com os termos do contrato, inclusive o uso da minha imagem facial para validar esta assinatura.';

/** Versões anteriores do modelo padrão. Lojas que nunca editaram o modelo recebem a versão atual. */
export const PREVIOUS_DEFAULT_TEMPLATE_BODIES = [DEFAULT_V1, DEFAULT_V2];
