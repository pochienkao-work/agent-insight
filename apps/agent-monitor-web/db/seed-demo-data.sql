-- 去識別化示範資料（由 backend/tests/seed.py 產生，僅假資料）。SEED_DEMO_DATA=true 時於首次初始化載入。
--
-- PostgreSQL database dump
--

\restrict GQGTjcqysbgPxBLfjWvndcaIv3ODjQYyoLhJSLS3NuItKCb4qRdXOqMi1AfTzha

-- Dumped from database version 17.11 (Debian 17.11-1.pgdg13+2)
-- Dumped by pg_dump version 17.11 (Debian 17.11-1.pgdg13+2)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Data for Name: app_setting; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: project; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.project (id, folder_key, display_path, created_at, source, os_user, hostname) VALUES (1, 'alice-proj', '/work/alice', '2026-10-21 14:33:16.015186+00', 'claude-code', 'alice', 'HOST-A') ON CONFLICT DO NOTHING;
INSERT INTO public.project (id, folder_key, display_path, created_at, source, os_user, hostname) VALUES (2, 'bob-proj', '/work/bob', '2026-10-21 14:33:16.015186+00', 'codex', 'bob', 'HOST-A') ON CONFLICT DO NOTHING;
INSERT INTO public.project (id, folder_key, display_path, created_at, source, os_user, hostname) VALUES (3, 'carol-proj', '/work/carol', '2026-10-21 14:33:16.015186+00', 'claude-code', 'carol', 'HOST-B') ON CONFLICT DO NOTHING;
INSERT INTO public.project (id, folder_key, display_path, created_at, source, os_user, hostname) VALUES (4, 'carol-gem', '/work/carol-gem', '2026-10-21 14:33:16.015186+00', 'gemini', 'carol', 'HOST-B') ON CONFLICT DO NOTHING;


--
-- Data for Name: session; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.session (session_id, project_id, title, first_ts, last_ts, created_at, title_origin, source, os_user, hostname) VALUES ('S-ALICE-1', 1, 'Alice 的工作階段', '2026-10-21 13:33:15.886403+00', '2026-10-21 14:13:15.886403+00', '2026-10-21 14:33:16.015186+00', NULL, 'claude-code', 'alice', 'HOST-A') ON CONFLICT DO NOTHING;
INSERT INTO public.session (session_id, project_id, title, first_ts, last_ts, created_at, title_origin, source, os_user, hostname) VALUES ('S-BOB-1', 2, 'Bob 的祕密提問', '2026-10-21 13:48:15.886403+00', '2026-10-21 13:53:15.886403+00', '2026-10-21 14:33:16.015186+00', NULL, 'codex', 'bob', 'HOST-A') ON CONFLICT DO NOTHING;
INSERT INTO public.session (session_id, project_id, title, first_ts, last_ts, created_at, title_origin, source, os_user, hostname) VALUES ('S-CAROL-1', 3, 'Carol 的提問', '2026-10-21 13:58:15.886403+00', '2026-10-21 14:03:15.886403+00', '2026-10-21 14:33:16.015186+00', NULL, 'claude-code', 'carol', 'HOST-B') ON CONFLICT DO NOTHING;
INSERT INTO public.session (session_id, project_id, title, first_ts, last_ts, created_at, title_origin, source, os_user, hostname) VALUES ('S-CAROL-G1', 4, 'Carol Gemini', '2026-10-21 14:08:15.886403+00', '2026-10-21 14:09:15.886403+00', '2026-10-21 14:33:16.015186+00', NULL, 'gemini', 'carol', 'HOST-B') ON CONFLICT DO NOTHING;


--
-- Data for Name: message; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (1, 'S-ALICE-1', '50e986ddb5db4101b4b5c953e64de74b', 'user', '2026-10-21 13:33:15.886403+00', NULL, NULL, NULL, NULL, false, 'claude-code') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (2, 'S-ALICE-1', 'b0751407f6ea400d93569ee7aceeddd6', 'assistant', '2026-10-21 13:43:15.886403+00', 'test-model', 'brainstorm', NULL, NULL, false, 'claude-code') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (3, 'S-ALICE-1', '045bf5020c0f4fdab7d7cc58aa6ac9ec', 'user', '2026-10-21 14:03:15.886403+00', NULL, NULL, NULL, 'brainstorm', false, 'claude-code') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (4, 'S-ALICE-1', 'd03d6b2fa71c407baabe035a4632cc6c', 'assistant', '2026-10-21 14:13:15.886403+00', 'test-model', NULL, NULL, NULL, false, 'claude-code') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (5, 'S-BOB-1', 'e2f4402f8f714cbdb81882673265b8a0', 'user', '2026-10-21 13:48:15.886403+00', NULL, NULL, NULL, NULL, false, 'codex') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (6, 'S-BOB-1', '505d49508f0b49a38e707324fe804147', 'assistant', '2026-10-21 13:53:15.886403+00', 'test-model', NULL, NULL, NULL, false, 'codex') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (7, 'S-CAROL-1', 'd9af4cd0f93b435fa45d90acf31c6b67', 'user', '2026-10-21 13:58:15.886403+00', NULL, NULL, NULL, NULL, false, 'claude-code') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (8, 'S-CAROL-1', '494d09504ea2499d89a85bc46ad25d29', 'assistant', '2026-10-21 14:03:15.886403+00', 'test-model', NULL, NULL, NULL, false, 'claude-code') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (9, 'S-CAROL-G1', 'c92d68fc208f49b28dabfe2553e39be9', 'user', '2026-10-21 14:08:15.886403+00', NULL, NULL, NULL, NULL, false, 'gemini') ON CONFLICT DO NOTHING;
INSERT INTO public.message (id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (10, 'S-CAROL-G1', '5788d248c7434212a0501f27bd07b6d5', 'assistant', '2026-10-21 14:09:15.886403+00', 'gemini-x', NULL, NULL, NULL, false, 'gemini') ON CONFLICT DO NOTHING;


--
-- Data for Name: message_part; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (1, '647db39756fe4bbbae063d74cd5f7b7c', 'alice 想問 alpha 專案的進度', 1) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (2, 'a312bd957b24473bbb97db1382533670', '好的 這是 alpha 的回覆', 2) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (3, 'a6b74fd087f14eac8c655fe52265917a', '/brainstorm 新點子', 3) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (4, '0ae4956a5e324711a3a92a60b0361f79', '第二則回覆', 4) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (5, '99cffb6178ae4aef987bd1a3c3a341a7', 'bob 的祕密提問內容', 5) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (6, 'b936108805ab4af8a6aff172a8337dc5', 'bob 的回覆', 6) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (7, 'cda91e1f57ef498f82fec8bea40b483e', 'carol question alpha', 7) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (8, '606fc062c5bc407ab2824ef8b3343c62', 'carol answer', 8) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (9, '0222f3810bf4467d98082105c235cbe2', 'gemini 提問', 9) ON CONFLICT DO NOTHING;
INSERT INTO public.message_part (message_id, line_uuid, content, seq) VALUES (10, 'eaafe62db2b547eb8df01659a76329c7', 'gemini 回覆', 10) ON CONFLICT DO NOTHING;


--
-- Data for Name: model_price; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (1, 'gpt-5.5', 5.000000, 30.000000, 0.000000, 0.500000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (2, 'gpt-5.4-mini', 0.750000, 4.500000, 0.000000, 0.075000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (3, 'gpt-5.6-terra', 2.000000, 12.000000, 0.000000, 0.200000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (4, 'gpt-5.6-luna', 0.200000, 1.200000, 0.000000, 0.020000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (5, 'gemini-3.1-pro-preview', 2.000000, 12.000000, 0.000000, 0.200000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (6, 'gemini-3-flash-preview', 0.500000, 3.000000, 0.000000, 0.050000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (7, 'gemini-3.5-flash-lite', 0.300000, 2.500000, 0.000000, 0.030000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (8, 'gemini-3.1-flash-lite', 0.250000, 1.500000, 0.000000, 0.025000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (9, 'gemini-2.5-pro', 1.250000, 10.000000, 0.000000, 0.125000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (10, 'gemini-2.5-flash', 0.300000, 2.500000, 0.000000, 0.030000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (11, 'gemini-2.5-flash-lite', 0.100000, 0.400000, 0.000000, 0.010000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (12, 'gemini-3.8-flash', 0.750000, 3.750000, 0.000000, 0.075000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (13, 'gemini-3.8-flash', 1.500000, 7.500000, 0.000000, 0.150000, 'USD', '2027-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (14, 'gemini-3.6-flash', 0.750000, 3.750000, 0.000000, 0.075000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (15, 'gemini-3.6-flash', 1.500000, 7.500000, 0.000000, 0.150000, 'USD', '2027-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (16, 'gemini-4-argon', 2.000000, 10.000000, 0.000000, 0.100000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (17, 'gemini-4-argon', 4.000000, 20.000000, 0.000000, 0.200000, 'USD', '2026-12-01 00:00:00+00', '2026-10-21 14:33:16.005281+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (18, 'claude-fable-5-1', 10.000000, 50.000000, 12.500000, 0.250000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (19, 'claude-mythos-5-1', 10.000000, 50.000000, 12.500000, 0.250000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (20, 'claude-opus-5-5', 4.000000, 20.000000, 5.000000, 0.200000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (21, 'claude-sonnet-5-5', 2.000000, 10.000000, 2.500000, 0.100000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (22, 'claude-haiku-5-5', 0.100000, 0.500000, 0.125000, 0.010000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (23, 'claude-fable-5', 10.000000, 50.000000, 12.500000, 1.000000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (24, 'claude-mythos-5', 10.000000, 50.000000, 12.500000, 1.000000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (25, 'claude-opus-5', 5.000000, 25.000000, 6.250000, 0.500000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (26, 'claude-opus-4-8', 5.000000, 25.000000, 6.250000, 0.500000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (27, 'claude-opus-4-7', 5.000000, 25.000000, 6.250000, 0.500000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (28, 'claude-opus-4-6', 5.000000, 25.000000, 6.250000, 0.500000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (29, 'claude-opus-4-5-20251101', 5.000000, 25.000000, 6.250000, 0.500000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (30, 'claude-sonnet-5', 2.000000, 10.000000, 2.500000, 0.200000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (31, 'claude-sonnet-4-6', 3.000000, 15.000000, 3.750000, 0.300000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (32, 'claude-sonnet-4-5-20250929', 3.000000, 15.000000, 3.750000, 0.300000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (33, 'claude-haiku-4-5-20251001', 1.000000, 5.000000, 1.250000, 0.100000, 'USD', '1970-01-01 00:00:00+00', '2026-10-21 14:33:16.009583+00') ON CONFLICT DO NOTHING;
INSERT INTO public.model_price (id, model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from, created_at) VALUES (34, 'test-model', 3.000000, 15.000000, 3.750000, 0.300000, 'USD', '2020-01-01 00:00:00+00', '2026-10-21 14:33:16.015186+00') ON CONFLICT DO NOTHING;


--
-- Data for Name: scan_state; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: tool_call; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.tool_call (tool_use_id, message_id, name, file_path, skill_name) VALUES ('a4e4c05b8dd94c2cadc944aa139b4be2', 2, 'Edit', '/work/alice/a.py', NULL) ON CONFLICT DO NOTHING;
INSERT INTO public.tool_call (tool_use_id, message_id, name, file_path, skill_name) VALUES ('a55f6984f02544b788cd358ad5dd4b42', 2, 'Skill', NULL, 'brainstorm') ON CONFLICT DO NOTHING;


--
-- Data for Name: usage; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens) VALUES (2, 1000, 500, 0, 0) ON CONFLICT DO NOTHING;
INSERT INTO public.usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens) VALUES (4, 2000, 1000, 0, 0) ON CONFLICT DO NOTHING;
INSERT INTO public.usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens) VALUES (6, 500, 100, 0, 0) ON CONFLICT DO NOTHING;
INSERT INTO public.usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens) VALUES (8, 4000, 2000, 0, 0) ON CONFLICT DO NOTHING;


--
-- Name: message_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.message_id_seq', 10, true);


--
-- Name: message_part_seq_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.message_part_seq_seq', 10, true);


--
-- Name: model_price_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.model_price_id_seq', 34, true);


--
-- Name: project_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.project_id_seq', 4, true);


--
-- PostgreSQL database dump complete
--

\unrestrict GQGTjcqysbgPxBLfjWvndcaIv3ODjQYyoLhJSLS3NuItKCb4qRdXOqMi1AfTzha

