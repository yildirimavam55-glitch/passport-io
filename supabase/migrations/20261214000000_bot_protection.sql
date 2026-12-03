-- Schutz gegen Bots / Wegwerf-Adressen (12/2026)
-- 1) Liste gesperrter E-Mail-Domains (Wegwerf-Postfächer). Erweiterbar per SQL/Panel.
create table if not exists public.blocked_email_domains (
  domain text primary key,
  created_at timestamptz not null default now()
);
alter table public.blocked_email_domains enable row level security; -- keine öffentlichen Rechte

insert into public.blocked_email_domains (domain) values
('10minutemail.com'),('10minutemail.net'),('10minutemail.de'),('20minutemail.com'),('33mail.com'),('anonaddy.me'),('burnermail.io'),
('byom.de'),('change-mail.net'),('cock.li'),('discard.email'),('discardmail.com'),('discardmail.de'),('dispostable.com'),('dropmail.me'),
('einrot.com'),('emailondeck.com'),('emailfake.com'),('emltmp.com'),('fakeinbox.com'),('fakemail.net'),('fakemailgenerator.com'),
('getairmail.com'),('getnada.com'),('guerrillamail.com'),('guerrillamail.net'),('guerrillamail.org'),('guerrillamail.biz'),('guerrillamail.de'),
('guerrillamailblock.com'),('grr.la'),('sharklasers.com'),('spam4.me'),('pokemail.net'),('harakirimail.com'),('inboxbear.com'),('inboxkitten.com'),
('jetable.org'),('kurzepost.de'),('mail-temp.com'),('mailcatch.com'),('maildrop.cc'),('mailinator.com'),('mailinator.net'),('mailinator2.com'),
('mailnesia.com'),('mailnull.com'),('mailpoof.com'),('mailsac.com'),('mailtemp.info'),('mintemail.com'),('mohmal.com'),('moakt.com'),
('mytemp.email'),('mytrashmail.com'),('nada.email'),('nowmymail.com'),('objectmail.com'),('owlymail.com'),('rcpt.at'),('sofort-mail.de'),
('spambog.com'),('spambog.de'),('spamgourmet.com'),('spamex.com'),('spamfree24.org'),('spaml.de'),('tempail.com'),('tempinbox.com'),
('tempmail.com'),('tempmail.net'),('tempmail.de'),('temp-mail.org'),('temp-mail.io'),('tempmailo.com'),('tempmail.plus'),('tempmailaddress.com'),
('tempr.email'),('throwawaymail.com'),('trash-mail.com'),('trash-mail.de'),('trashmail.com'),('trashmail.de'),('trashmail.net'),('trashmail.io'),
('trbvm.com'),('wegwerfmail.de'),('wegwerfmail.net'),('wegwerfmail.org'),('wegwerf-email.de'),('yopmail.com'),('yopmail.fr'),('yopmail.net'),
('cool.fr.nf'),('jetable.fr.nf'),('nospam.ze.tc'),('nomail.xl.cx'),('mega.zik.dj'),('speed.1s.fr'),('courriel.fr.nf'),('moncourrier.fr.nf'),
('monemail.fr.nf'),('monmail.fr.nf'),('mvrht.net'),('emailtemporanea.net'),('correotemporal.org'),('zetmail.com'),('tmail.ws'),('tmpmail.org'),
('tmpmail.net'),('tmpeml.com'),('1secmail.com'),('1secmail.org'),('1secmail.net'),('esiix.com'),('wwjmp.com'),('xojxe.com'),('yoggm.com'),
('kzccv.com'),('qiott.com'),('laafd.com'),('txcct.com'),('vjuum.com'),('linshiyouxiang.net'),('mailto.plus'),('fexpost.com'),('fexbox.org'),
('rover.info'),('inpwa.com'),('chacuo.net'),('emailnax.com'),('smailpro.com'),('tempmailer.com'),('tempmailer.de'),('mailbox.in.ua'),
('crazymailing.com'),('deadaddress.com'),('mailforspam.com'),('spambox.us'),('incognitomail.org'),('mailexpire.com'),('ezztt.com'),
('gufum.com'),('dcctb.com'),('icznn.com'),('bheps.com'),('cevipsa.com'),('cpav3.com'),('nuclene.com'),('steveix.com'),('mocvn.com'),
('tenvil.com'),('tgvis.com'),('amozix.com'),('anypsd.com'),('bymercy.com'),('ruutukf.com'),('zslsz.com'),('vintomaper.com'),('hotmail.tm'),
('minuteinbox.com'),('emailtemp.org'),('tempemail.co'),('tempemailco.com'),('instaddr.ch'),('instaddr.win'),('mailvn.top'),('etempmail.com'),
('tempmail.dev'),('internxt.com'),('luxusmail.org'),('fake-mail.net'),('inboxes.com'),('mail.tm'),('mail.gw'),('bugfoo.com'),('dpptd.com')
on conflict do nothing;

-- Prüfung für die Funktionen (account/questions) und den Auth-Hook
create or replace function public.email_blocked(p_email text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.blocked_email_domains b
    where lower(split_part(coalesce(p_email, ''), '@', 2)) = b.domain
       or lower(split_part(coalesce(p_email, ''), '@', 2)) like '%.' || b.domain
  );
$$;
revoke all on function public.email_blocked(text) from public, anon, authenticated;
grant execute on function public.email_blocked(text) to service_role;

-- 2) Supabase Auth Hook „Before User Created“: Wegwerf-Adressen gar nicht erst registrieren
--    Einschalten: Supabase → Authentication → Auth Hooks → Before User Created → Postgres → public.hook_before_user_created
create or replace function public.hook_before_user_created(event jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_email text := coalesce(event->'user'->>'email', '');
begin
  if v_email <> '' and public.email_blocked(v_email) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', 'disposable_email'));
  end if;
  return '{}'::jsonb;
end;
$$;
revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
grant usage on schema public to supabase_auth_admin;
grant select on public.blocked_email_domains to supabase_auth_admin;
