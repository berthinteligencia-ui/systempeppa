-- FolhaPro: tabelas novas. Cole tudo no Supabase > SQL Editor > New query > Run.
-- Pode rodar mais de uma vez. Não altera nem apaga nenhuma tabela da folha.

begin;

-- ============================================================ 1. Permissões por perfil
create table if not exists public.role_permissions (
  company_id   text not null references public."Company"(id) on delete cascade,
  role         text not null check (role in ('RH','GESTOR','FUNCIONARIO')),
  permissions  jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now(),
  primary key (company_id, role)
);
-- só o servidor do sistema acessa
alter table public.role_permissions enable row level security;
revoke all on public.role_permissions from anon, authenticated;
grant select, insert, update, delete on public.role_permissions to service_role;

-- ============================================================ 2. CRM e WhatsApp (área "crm")
-- CRM e WhatsApp. Fica no schema "crm": não colide com tabelas do sistema que recebe o kit.
-- Pode rodar quantas vezes quiser. Funciona em qualquer PostgreSQL 14+ (inclusive Supabase, Neon, RDS).
-- "conta" separa empresas/unidades: é o identificador que o SEU sistema já usa para elas.
create schema if not exists crm;
revoke all on schema crm from public;

create table if not exists crm.contas (
  id                      text primary key check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  nome                    text not null default '' check (length(nome) <= 120),
  fuso                    text not null default 'America/Sao_Paulo',
  bot_ativo               boolean not null default false,            -- conversas novas começam com o robô
  silencio_inicio         smallint not null default 20 check (silencio_inicio between 0 and 23), -- campanhas não saem das 20h
  silencio_fim            smallint not null default 8 check (silencio_fim between 0 and 23),     -- às 8h
  limite_campanha_diario  integer not null default 50 check (limite_campanha_diario between 1 and 1000),
  pareado                 boolean not null default false,            -- há sessão válida: reconecta ao ligar
  whatsapp_status         text not null default 'desconectado' check (whatsapp_status in ('desconectado','conectando','conectado')),
  whatsapp_numero         text,
  whatsapp_nome           text,
  criada_em               timestamptz not null default now()
);

-- Quem lê esta tabela com a chave consegue usar o WhatsApp da conta.
create table if not exists crm.sessao_whatsapp (
  conta          text not null references crm.contas(id) on delete cascade,
  chave          text not null,
  valor_cifrado  text not null,
  primary key (conta, chave)
);

create table if not exists crm.etapas (
  id     uuid primary key default gen_random_uuid(),
  conta  text not null references crm.contas(id) on delete cascade,
  slug   text not null check (slug ~ '^[a-z0-9_]{1,40}$'),
  nome   text not null check (length(btrim(nome)) between 1 and 60),
  ordem  integer not null,
  cor    text check (cor ~ '^#[0-9a-fA-F]{6}$'),
  unique (id, conta),
  unique (conta, slug)
);

create table if not exists crm.contatos (
  id               uuid primary key default gen_random_uuid(),
  conta            text not null references crm.contas(id) on delete cascade,
  externo_id       text,                                              -- id da mesma pessoa no seu sistema
  nome             text not null check (length(btrim(nome)) between 1 and 160),
  telefone         text not null check (telefone ~ '^\+[1-9][0-9]{7,14}$'),
  email            text,
  nascimento       date,
  origem           text,
  dados            jsonb not null default '{}'::jsonb,                -- campos próprios do seu negócio
  etapa_id         uuid,
  responsavel_ref  text,                                              -- id do usuário no seu sistema
  opt_out          boolean not null default false,
  opt_out_em       timestamptz,
  anonimizado_em   timestamptz,
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now(),
  unique (id, conta),
  foreign key (etapa_id, conta) references crm.etapas(id, conta)
);
create unique index if not exists contatos_telefone_uq on crm.contatos (conta, telefone) where anonimizado_em is null;
create unique index if not exists contatos_externo_uq on crm.contatos (conta, externo_id) where externo_id is not null;
create index if not exists contatos_etapa_idx on crm.contatos (conta, etapa_id);

create table if not exists crm.etapa_historico (
  id          bigint generated always as identity primary key,
  conta       text not null,
  contato_id  uuid not null,
  de          text,
  para        text not null,
  por         text,
  em          timestamptz not null default now(),
  foreign key (contato_id, conta) references crm.contatos(id, conta) on delete cascade
);
create index if not exists etapa_historico_idx on crm.etapa_historico (contato_id, em desc);

-- Só acrescenta: o estado atual é o último registro de cada tipo.
create table if not exists crm.consentimentos (
  id          bigint generated always as identity primary key,
  conta       text not null,
  contato_id  uuid not null,
  tipo        text not null check (tipo in ('marketing','tratamento_dados')),
  concedido   boolean not null,
  canal       text not null,
  versao      text not null,                                          -- versão do termo aceito
  por         text,
  em          timestamptz not null default clock_timestamp(),
  foreign key (contato_id, conta) references crm.contatos(id, conta) on delete cascade
);
create index if not exists consentimentos_idx on crm.consentimentos (contato_id, tipo, id desc);

create table if not exists crm.tags (
  id     uuid primary key default gen_random_uuid(),
  conta  text not null references crm.contas(id) on delete cascade,
  nome   text not null check (length(btrim(nome)) between 1 and 60),
  cor    text check (cor ~ '^#[0-9a-fA-F]{6}$'),
  unique (id, conta),
  unique (conta, nome)
);
create table if not exists crm.contato_tags (
  conta       text not null,
  contato_id  uuid not null,
  tag_id      uuid not null,
  primary key (contato_id, tag_id),
  foreign key (contato_id, conta) references crm.contatos(id, conta) on delete cascade,
  foreign key (tag_id, conta) references crm.tags(id, conta) on delete cascade
);
create index if not exists contato_tags_tag_idx on crm.contato_tags (tag_id);

create table if not exists crm.notas (
  id             uuid primary key default gen_random_uuid(),
  conta          text not null,
  contato_id     uuid not null,
  autor_ref      text,
  autor_nome     text,
  texto_cifrado  text not null,
  criada_em      timestamptz not null default now(),
  foreign key (contato_id, conta) references crm.contatos(id, conta) on delete cascade
);
create index if not exists notas_idx on crm.notas (contato_id, criada_em desc);

create table if not exists crm.conversas (
  id                  uuid primary key default gen_random_uuid(),
  conta               text not null,
  contato_id          uuid not null,
  jid                 text check (jid ~ '^[0-9]+@(s\.whatsapp\.net|lid)$'), -- endereço de resposta; null = usar o telefone
  modo                text not null default 'humano' check (modo in ('bot','humano')),
  status              text not null default 'aberta' check (status in ('aberta','encerrada')),
  nao_lidas           integer not null default 0 check (nao_lidas >= 0),
  versao              integer not null default 0,                     -- muda a cada mensagem: o robô só envia se nada mudou
  ultima_mensagem_em  timestamptz not null default now(),
  criada_em           timestamptz not null default now(),
  unique (id, conta),
  unique (conta, contato_id),
  foreign key (contato_id, conta) references crm.contatos(id, conta) on delete cascade
);
create unique index if not exists conversas_jid_uq on crm.conversas (conta, jid) where jid is not null;
create index if not exists conversas_lista_idx on crm.conversas (conta, ultima_mensagem_em desc);

create table if not exists crm.mensagens (
  id               uuid primary key default gen_random_uuid(),
  conta            text not null,
  conversa_id      uuid not null,
  provedor_id      text,                                              -- id no WhatsApp
  extras           text[] not null default '{}',                      -- outros ids da mesma mensagem (nome antes do áudio)
  chave            text,                                              -- enviada pelo seu sistema para não duplicar
  autor            text not null check (autor in ('contato','equipe','bot','celular','sistema')),
  autor_ref        text,
  autor_nome       text,
  tipo             text not null default 'texto' check (tipo in ('texto','midia')),
  texto_cifrado    text not null,
  status           text not null check (status in ('recebida','enviando','enviada','falhou')),
  erro             text,
  entrega          smallint not null default 0 check (entrega between 0 and 2), -- 1 = entregue, 2 = lida
  resposta_a       uuid references crm.mensagens(id) on delete set null,
  encaminhada      boolean not null default false,
  reacao_contato   text check (length(reacao_contato) <= 32),
  reacao_equipe    text check (length(reacao_equipe) <= 32),
  editada_em       timestamptz,
  apagada_em       timestamptz,
  midia_mime       text check (midia_mime ~ '^(image/(jpeg|png|webp|gif)|audio/[a-z0-9.+-]+|application/pdf)$'),
  midia_tamanho    bigint check (midia_tamanho >= 0),
  midia_ref        text,                                              -- cifrado: como baixar do WhatsApp
  midia_caminho    text,
  criada_em        timestamptz not null default clock_timestamp(),
  foreign key (conversa_id, conta) references crm.conversas(id, conta) on delete cascade
);
-- apagada só do CRM: o texto e o arquivo somem, mas a linha fica para o WhatsApp não trazer a mensagem de volta
alter table crm.mensagens add column if not exists oculta boolean not null default false;
create unique index if not exists mensagens_provedor_uq on crm.mensagens (conversa_id, provedor_id) where provedor_id is not null;
create unique index if not exists mensagens_chave_uq on crm.mensagens (conta, chave) where chave is not null;
create index if not exists mensagens_conversa_idx on crm.mensagens (conversa_id, criada_em desc);
create index if not exists mensagens_conta_provedor_idx on crm.mensagens (conta, provedor_id);
create index if not exists mensagens_extras_idx on crm.mensagens using gin (extras);

-- Arquivo de mensagem apagada (ou de contato anonimizado) entra aqui e a rotina remove do disco.
create table if not exists crm.midias_apagar (caminho text primary key, criada_em timestamptz not null default now());
create or replace function crm.mensagens_midia() returns trigger language plpgsql set search_path = crm, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    insert into crm.midias_apagar (caminho) values (old.midia_caminho) on conflict do nothing;
    return null;
  end if;
  -- apagada não guarda nem volta a receber arquivo (download em andamento)
  insert into crm.midias_apagar (caminho) select distinct x from unnest(array[old.midia_caminho, new.midia_caminho]) x where x is not null on conflict do nothing;
  new.midia_mime := null; new.midia_tamanho := null; new.midia_ref := null; new.midia_caminho := null;
  new.reacao_contato := null; new.reacao_equipe := null;
  return new;
end $$;
revoke execute on function crm.mensagens_midia() from public;
drop trigger if exists mensagens_midia_del on crm.mensagens;
create trigger mensagens_midia_del after delete on crm.mensagens for each row when (old.midia_caminho is not null) execute function crm.mensagens_midia();
drop trigger if exists mensagens_midia_upd on crm.mensagens;
create trigger mensagens_midia_upd before update on crm.mensagens for each row when (new.apagada_em is not null) execute function crm.mensagens_midia();

create table if not exists crm.campanhas (
  id            uuid primary key default gen_random_uuid(),
  conta         text not null references crm.contas(id) on delete cascade,
  nome          text not null check (length(btrim(nome)) between 1 and 120),
  mensagem      text not null check (length(btrim(mensagem)) between 1 and 900),
  segmento      jsonb not null default '{}'::jsonb,
  status        text not null default 'rascunho' check (status in ('rascunho','enviando','concluida','cancelada')),
  agendada_para timestamptz,
  criada_em     timestamptz not null default now(),
  concluida_em  timestamptz,
  unique (id, conta)
);
create table if not exists crm.campanha_envios (
  id            uuid primary key default gen_random_uuid(),
  conta         text not null,
  campanha_id   uuid not null,
  contato_id    uuid not null,
  status        text not null default 'pendente' check (status in ('pendente','enviando','enviado','falhou','ignorado')),
  reservado_em  timestamptz,
  enviado_em    timestamptz,
  erro          text,
  unique (campanha_id, contato_id),
  foreign key (campanha_id, conta) references crm.campanhas(id, conta) on delete cascade,
  foreign key (contato_id, conta) references crm.contatos(id, conta) on delete cascade
);
create index if not exists campanha_envios_fila_idx on crm.campanha_envios (conta, status);

-- Avisos para o seu sistema. Guarda só ids: o conteúdo é lido na hora do envio.
create table if not exists crm.eventos (
  id           bigint generated always as identity primary key,
  conta        text not null references crm.contas(id) on delete cascade,
  tipo         text not null,
  dados        jsonb not null,
  tentativas   integer not null default 0,
  proxima_em   timestamptz not null default now(),
  entregue_em  timestamptz,
  desistiu_em  timestamptz,
  criado_em    timestamptz not null default now()
);
create index if not exists eventos_fila_idx on crm.eventos (proxima_em) where entregue_em is null and desistiu_em is null;

-- Segunda barreira: mesmo que alguém dê acesso ao schema, sem política ninguém além do dono lê.
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'crm' loop
    execute format('alter table crm.%I enable row level security', t.tablename);
    execute format('revoke all on crm.%I from public', t.tablename);
  end loop;
end $$;

commit;

-- faz a API do Supabase enxergar a tabela nova
notify pgrst, 'reload schema';
