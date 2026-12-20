-- Apply after the base schema. All cache access goes through the API.
begin;
create table public.report_embeddings (
  feature_key text primary key,
  features real[] not null check (cardinality(features) between 1 and 4096),
  generated_at timestamptz not null default now()
);
-- One sparse score map per lost feature. Keys include model and input revision.
create table public.similarity_results (
  feature_key text primary key,
  scores jsonb not null,
  calculated_at timestamptz not null default now()
);
alter table public.report_embeddings enable row level security;
alter table public.similarity_results enable row level security;
revoke all on public.report_embeddings, public.similarity_results from public, anon, authenticated;
grant select, insert, update, delete on public.report_embeddings, public.similarity_results to service_role;

create function public.merge_report_scores(changes jsonb) returns void
language sql security invoker set search_path = '' as $$
  insert into public.similarity_results as existing(feature_key,scores)
  select key,value from jsonb_each(changes)
  on conflict (feature_key) do update
    set scores = existing.scores || excluded.scores, calculated_at = now();
$$;

create function public.confirm_found_handover(report_id integer, admin_id integer)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare actor record; saved record;
begin
  select name,role into actor from public.users
    where id = admin_id and status = 'active' and role in ('admin','superadmin');
  if not found then raise insufficient_privilege; end if;
  update public.found_items set status='active', last_updated=now()
    where id=report_id and status='pending'
    returning id,status,last_updated into saved;
  if not found then return null; end if;
  insert into public.activity_logs(action,details,user_name,role,"timestamp")
    values ('approve',format('Found report #%s approved (status: active).',report_id),actor.name,actor.role,now());
  return to_jsonb(saved);
end;
$$;
revoke execute on function public.merge_report_scores(jsonb), public.confirm_found_handover(integer,integer) from public, anon, authenticated;
grant execute on function public.merge_report_scores(jsonb), public.confirm_found_handover(integer,integer) to service_role;

-- Content revisions stay stable through approvals, edits to other fields and retries.
create function public.track_embedding_inputs() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.image is distinct from old.image then
    new.photo_key := encode(sha256(convert_to(nullif(new.image,''),'UTF8')),'hex');
    new.image_embedding := null;
    new.embedding_due := now();
  end if;
  if tg_op = 'INSERT' or new.description is distinct from old.description then
    new.text_embedding := null;
    new.embedding_due := now();
  end if;
  return new;
end;
$$;
revoke execute on function public.track_embedding_inputs() from public, anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['lost_items','found_items'] loop
    execute format('alter table public.%I add column photo_key text, add column embedding_due timestamptz',t);
    execute format($q$update public.%I set
      photo_key=encode(sha256(convert_to(nullif(image,''),'UTF8')),'hex'),
      embedding_due=now() where nullif(image,'') is not null or
        (nullif(trim(description),'') is not null and coalesce(cardinality(text_embedding),0)=0)$q$,t);
    execute format('create index on public.%I (embedding_due,id) where embedding_due is not null',t);
    execute format('create trigger embedding_inputs before insert or update of image,description on public.%I
      for each row execute function public.track_embedding_inputs()',t);
    -- A lease or vector write alone must not reload every open admin page.
    if exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'admin_notification_changed')
      and to_regprocedure('private.broadcast_admin_notification()') is not null then
      execute format('drop trigger admin_notification_changed on public.%I',t);
      execute format('create trigger admin_notification_changed after insert or delete or update of %s on public.%I
        for each statement execute function private.broadcast_admin_notification()',
        (select string_agg(quote_ident(attname), ',') from pg_attribute
          where attrelid = ('public.' || t)::regclass and attnum > 0 and not attisdropped
            and attname not in ('text_embedding','image_embedding','embedding_due','photo_key')),t);
    end if;
  end loop;
end $$;
commit;
