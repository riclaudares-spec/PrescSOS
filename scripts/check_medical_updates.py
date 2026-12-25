#!/usr/bin/env python3
"""Robô semanal de monitoramento de diretrizes médicas para o PrescSOS.

Fontes monitoradas (apenas fontes oficiais e validadas):
  1. PubMed / NCBI E-utilities (Practice Guidelines & Consensus nos temas do PrescSOS + periódicos de Sociedades Brasileiras)
  2. Ministério da Saúde — CONITEC / PCDT (Protocolos Clínicos e Diretrizes Terapêuticas)
  3. Sociedades Médicas Brasileiras (SBC, SBD, SBP, SBPT, SBI, SBEM, ABRAMEDE)

Registra novas diretrizes detectadas com links oficiais em updates/weekly_log.md
e mantém controle de deduplicação em updates/seen_items.json para revisão clínica
rastreável pelo Dr. Ricardo Laudares S. Zordan (CRM 293854/SP).
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import html
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

REPO_ROOT = Path(__file__).resolve().parent.parent
UPDATES_DIR = REPO_ROOT / "updates"
WEEKLY_LOG_PATH = UPDATES_DIR / "weekly_log.md"
SEEN_ITEMS_PATH = UPDATES_DIR / "seen_items.json"

USER_AGENT = "PrescSOS-MedicalSync/1.0 (+https://github.com/riclaudares-spec/PrescSOS)"
HTTP_TIMEOUT = 20

# Consultas oficiais PubMed (NCBI E-utilities) alinhadas aos capítulos do PrescSOS
PUBMED_QUERIES: list[tuple[str, str]] = [
    (
        "PubMed • Emergência / ACLS / Sepse",
        '("Practice Guideline"[pt] OR "Guideline"[pt] OR "Consensus Development Conference"[pt]) '
        'AND (cardiopulmonary resuscitation OR sepsis OR anaphylaxis OR stroke OR "status epilepticus" OR "acute coronary syndrome")',
    ),
    (
        "PubMed • Cardiologia / Pneumologia / Endocrinologia",
        '("Practice Guideline"[pt] OR "Guideline"[pt]) '
        'AND (hypertension OR "heart failure" OR "atrial fibrillation" OR asthma OR COPD OR pneumonia OR diabetes OR thyroid)',
    ),
    (
        "PubMed • Infectologia / Pediatria / APS",
        '("Practice Guideline"[pt] OR "Guideline"[pt]) '
        'AND (dengue OR "urinary tract infection" OR meningitis OR "antimicrobial stewardship" OR pediatrics OR bronchiolitis)',
    ),
    (
        "Sociedades Médicas BR (Indexadas PubMed)",
        '("Arq Bras Cardiol"[ta] OR "J Bras Pneumol"[ta] OR "J Pediatr (Rio J)"[ta] '
        'OR "Arch Endocrinol Metab"[ta] OR "Braz J Infect Dis"[ta] OR "Rev Assoc Med Bras"[ta]) '
        'AND (guideline[tiab] OR diretriz[tiab] OR consensus[tiab] OR consenso[tiab] OR position statement[tiab] OR "Practice Guideline"[pt])',
    ),
]

# Feeds e páginas oficiais do Ministério da Saúde (PCDT/CONITEC) e Sociedades Médicas Brasileiras
WEB_SOURCES: list[dict[str, str]] = [
    {
        "source": "Ministério da Saúde • CONITEC / PCDT (Notícias)",
        "category": "PCDT/CONITEC",
        "url": "https://www.gov.br/conitec/pt-br/assuntos/noticias",
        "kind": "html",
        "keywords": "pcdt|protocolo cl[ií]nico|diretriz|incorpora|consulta p[uú]blica|medicamento",
    },
    {
        "source": "Ministério da Saúde • CONITEC / PCDT (Portal)",
        "category": "PCDT/CONITEC",
        "url": "https://www.gov.br/conitec/pt-br/assuntos/avaliacao-de-tecnologias-em-saude/protocolos-clinicos-e-diretrizes-terapeuticas",
        "kind": "html",
        "keywords": "pcdt|protocolo|diretriz|atualiz",
    },
    {
        "source": "SBD • Diretriz Oficial da Sociedade Brasileira de Diabetes",
        "category": "Sociedades BR",
        "url": "https://diretriz.diabetes.org.br/feed/",
        "kind": "rss",
        "keywords": "diretriz|diabetes|insulina|glicemia|cetoacidose|tratamento|rastreamento",
    },
    {
        "source": "SBC • Sociedade Brasileira de Cardiologia (Diretrizes)",
        "category": "Sociedades BR",
        "url": "https://www.portal.cardiol.br/diretrizes",
        "kind": "html",
        "keywords": "diretriz|posicionamento|consenso",
    },
    {
        "source": "SBI • Sociedade Brasileira de Infectologia",
        "category": "Sociedades BR",
        "url": "https://infectologia.org.br/feed/",
        "kind": "rss",
        "keywords": "diretriz|nota|consenso|dengue|antimicrob|sepse|vacina|infecc|hiv|tb|pcdt|conitec|hanseniase|mpox",
    },
    {
        "source": "SBEM • Sociedade Brasileira de Endocrinologia e Metabologia",
        "category": "Sociedades BR",
        "url": "https://www.endocrino.org.br/feed/",
        "kind": "rss",
        "keywords": "diretriz|consenso|posicionamento|nota|diabetes|tireoid|obesidade|adrenal|osteoporose",
    },
    {
        "source": "SBP • Sociedade Brasileira de Pediatria",
        "category": "Sociedades BR",
        "url": "https://www.sbp.com.br/imprensa/noticias/",
        "kind": "html",
        "keywords": "documento cient[ií]fico|diretriz|consenso|nota de alerta|vacina|bronquiolite|asma|dengue",
    },
]


@dataclass
class MedicalUpdateItem:
    item_id: str
    category: str
    source: str
    title: str
    url: str
    published: str
    summary: str = ""


def make_item_id(url: str, title: str) -> str:
    key = (url.strip().lower() or title.strip().lower()).encode("utf-8")
    return hashlib.sha256(key).hexdigest()[:16]


def fetch_url(url: str, timeout: int = HTTP_TIMEOUT, retries: int = 2) -> bytes:
    ctx = ssl.create_default_context()
    last_exc: Exception | None = None
    for attempt in range(retries + 1):
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/json, application/xml, application/rss+xml, text/xml, text/html;q=0.9, */*;q=0.8",
                "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code in (429, 502, 503, 504) and attempt < retries:
                time.sleep(1.2 * (attempt + 1))
                continue
            raise
        except Exception as exc:
            last_exc = exc
            if attempt < retries:
                time.sleep(0.8)
                continue
            raise
    assert last_exc is not None
    raise last_exc


def clean_text(raw: str, max_len: int = 240) -> str:
    text = html.unescape(re.sub(r"<[^>]+>", " ", raw or ""))
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip() + "…"
    return text


def query_pubmed(days: int, max_per_query: int = 6) -> tuple[list[MedicalUpdateItem], list[dict]]:
    items: list[MedicalUpdateItem] = []
    statuses: list[dict] = []
    base = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
    api_key = os.environ.get("NCBI_API_KEY", "").strip()

    for label, term in PUBMED_QUERIES:
        try:
            params = {
                "db": "pubmed",
                "term": term,
                "reldate": str(days),
                "datetype": "edat",
                "retmax": str(max_per_query),
                "sort": "pub date",
                "retmode": "json",
            }
            if api_key:
                params["api_key"] = api_key
            search_url = f"{base}/esearch.fcgi?{urllib.parse.urlencode(params)}"
            search_data = json.loads(fetch_url(search_url).decode("utf-8"))
            id_list = search_data.get("esearchresult", {}).get("idlist", [])
            time.sleep(0.6)

            if not id_list:
                statuses.append({"source": label, "status": "ok", "found": 0})
                continue

            sum_params = {"db": "pubmed", "id": ",".join(id_list), "retmode": "json"}
            if api_key:
                sum_params["api_key"] = api_key
            sum_url = f"{base}/esummary.fcgi?{urllib.parse.urlencode(sum_params)}"
            sum_data = json.loads(fetch_url(sum_url).decode("utf-8")).get("result", {})
            time.sleep(0.6)

            found_count = 0
            for pmid in id_list:
                rec = sum_data.get(pmid)
                if not isinstance(rec, dict):
                    continue
                title = clean_text(rec.get("title", ""), max_len=260)
                if not title:
                    continue
                journal = clean_text(rec.get("fulljournalname") or rec.get("source") or "PubMed", max_len=100)
                pubdate = clean_text(rec.get("pubdate") or "", max_len=40)
                url = f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/"
                category = "Sociedades BR" if "Sociedades Médicas BR" in label else "PubMed"
                items.append(
                    MedicalUpdateItem(
                        item_id=f"pmid-{pmid}",
                        category=category,
                        source=f"{label} ({journal})",
                        title=title,
                        url=url,
                        published=pubdate or dt.date.today().isoformat(),
                        summary=f"PMID: {pmid} • {journal}",
                    )
                )
                found_count += 1

            statuses.append({"source": label, "status": "ok", "found": found_count})
            time.sleep(0.35)
        except Exception as exc:
            statuses.append({"source": label, "status": f"erro: {type(exc).__name__}", "found": 0})

    return items, statuses


def parse_rss_items(xml_bytes: bytes, cfg: dict[str, str], max_items: int = 6) -> list[MedicalUpdateItem]:
    items: list[MedicalUpdateItem] = []
    kw_re = re.compile(cfg["keywords"], re.IGNORECASE)
    root = ET.fromstring(xml_bytes)

    # Suporta RSS 2.0 (<item>) e Atom (<entry>)
    nodes = root.findall(".//item")
    if not nodes:
        nodes = root.findall(".//{http://www.w3.org/2005/Atom}entry")

    for node in nodes:
        title = clean_text(
            node.findtext("title") or node.findtext("{http://www.w3.org/2005/Atom}title") or "",
            max_len=240,
        )
        link = (node.findtext("link") or "").strip()
        if not link:
            atom_link = node.find("{http://www.w3.org/2005/Atom}link")
            if atom_link is not None:
                link = (atom_link.attrib.get("href") or "").strip()
        desc = clean_text(
            node.findtext("description")
            or node.findtext("{http://www.w3.org/2005/Atom}summary")
            or "",
            max_len=200,
        )
        pub = clean_text(
            node.findtext("pubDate")
            or node.findtext("{http://purl.org/dc/elements/1.1/}date")
            or node.findtext("{http://www.w3.org/2005/Atom}updated")
            or dt.date.today().isoformat(),
            max_len=40,
        )
        if not title or not link:
            continue
        if not kw_re.search(f"{title} {desc}"):
            continue
        items.append(
            MedicalUpdateItem(
                item_id=make_item_id(link, title),
                category=cfg["category"],
                source=cfg["source"],
                title=title,
                url=link,
                published=pub,
                summary=desc,
            )
        )
        if len(items) >= max_items:
            break
    return items


def parse_html_links(html_bytes: bytes, cfg: dict[str, str], max_items: int = 6) -> list[MedicalUpdateItem]:
    text = html_bytes.decode("utf-8", errors="ignore")
    kw_re = re.compile(cfg["keywords"], re.IGNORECASE)
    link_re = re.compile(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', re.IGNORECASE | re.DOTALL)
    items: list[MedicalUpdateItem] = []
    seen_local: set[str] = set()

    for href, inner in link_re.findall(text):
        title = clean_text(inner, max_len=220)
        if len(title) < 18 or not kw_re.search(title):
            continue
        full_url = urllib.parse.urljoin(cfg["url"], href.strip())
        if not full_url.startswith(("http://", "https://")):
            continue
        if full_url in seen_local:
            continue
        seen_local.add(full_url)
        items.append(
            MedicalUpdateItem(
                item_id=make_item_id(full_url, title),
                category=cfg["category"],
                source=cfg["source"],
                title=title,
                url=full_url,
                published=dt.date.today().isoformat(),
                summary="Detectado na página oficial de diretrizes",
            )
        )
        if len(items) >= max_items:
            break
    return items


def query_web_sources() -> tuple[list[MedicalUpdateItem], list[dict]]:
    items: list[MedicalUpdateItem] = []
    statuses: list[dict] = []

    for cfg in WEB_SOURCES:
        if cfg["kind"] == "skip_if_empty":
            continue
        try:
            raw = fetch_url(cfg["url"])
            if cfg["kind"] == "rss":
                found = parse_rss_items(raw, cfg)
            else:
                found = parse_html_links(raw, cfg)
            items.extend(found)
            statuses.append({"source": cfg["source"], "status": "ok", "found": len(found)})
        except Exception as exc:
            statuses.append(
                {
                    "source": cfg["source"],
                    "status": f"indisponível ({type(exc).__name__})",
                    "found": 0,
                }
            )
    return items, statuses


def load_seen_ids() -> set[str]:
    if not SEEN_ITEMS_PATH.exists():
        return set()
    try:
        data = json.loads(SEEN_ITEMS_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("seen_ids"), list):
            return set(str(x) for x in data["seen_ids"])
    except Exception:
        pass
    return set()


def save_seen_ids(seen_ids: Iterable[str]) -> None:
    UPDATES_DIR.mkdir(parents=True, exist_ok=True)
    payload = {
        "updated_at": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "count": len(set(seen_ids)),
        "seen_ids": sorted(set(seen_ids)),
    }
    SEEN_ITEMS_PATH.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def ensure_weekly_log_header() -> None:
    UPDATES_DIR.mkdir(parents=True, exist_ok=True)
    if WEEKLY_LOG_PATH.exists():
        return
    header = (
        "# Histórico Semanal de Atualizações Médicas — PrescSOS\n\n"
        "> Monitoramento automatizado semanal (toda segunda-feira às 06:00 UTC) de diretrizes validadas por:\n"
        "> - **Ministério da Saúde (PCDT / CONITEC)**\n"
        "> - **Sociedades Médicas Brasileiras** (SBC, SBD, SBP, SBPT, SBI, SBEM, ABRAMEDE)\n"
        "> - **PubMed (NCBI)** — *Practice Guidelines* e *Consensus Statements*\n\n"
        "**Governança Clínica:** Nenhuma dose ou conduta clínica em `public/index.html` é alterada sem validação final do "
        "**Dr. Ricardo Laudares S. Zordan (CRM 293854/SP)**. Cada ciclo gera registro rastreável abaixo com links oficiais.\n\n"
        "---\n"
    )
    WEEKLY_LOG_PATH.write_text(header, encoding="utf-8")


def format_markdown_section(
    run_date: str,
    days: int,
    new_items: list[MedicalUpdateItem],
    statuses: list[dict],
) -> str:
    lines: list[str] = [
        f"\n## Ciclo {run_date} (janela: últimos {days} dias)",
        "",
        f"- **Novas diretrizes/documentos detectados:** {len(new_items)}",
        "- **Status de revisão clínica:** `[ ] Pendente de revisão — Dr. Ricardo Laudares S. Zordan (CRM 293854/SP)`",
        "",
    ]

    if new_items:
        by_cat: dict[str, list[MedicalUpdateItem]] = {}
        for item in new_items:
            by_cat.setdefault(item.category, []).append(item)

        for cat in ["PCDT/CONITEC", "Sociedades BR", "PubMed"]:
            group = by_cat.get(cat, [])
            if not group:
                continue
            lines.append(f"### {cat} ({len(group)})")
            lines.append("")
            for it in group:
                lines.append(f"- [ ] **[{it.title}]({it.url})**")
                lines.append(f"  - Fonte: *{it.source}* • Data: `{it.published}`")
            lines.append("")
    else:
        lines.append("_Nenhuma nova diretriz inédita detectada neste ciclo._")
        lines.append("")

    lines.append("<details>")
    lines.append("<summary>Telemetria das fontes consultadas</summary>")
    lines.append("")
    lines.append("| Fonte | Status | Itens lidos |")
    lines.append("| :--- | :--- | :---: |")
    for st in statuses:
        lines.append(f"| {st['source']} | {st['status']} | {st['found']} |")
    lines.append("")
    lines.append("</details>")
    lines.append("")
    lines.append("---")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Verifica atualizações médicas semanais para o PrescSOS")
    parser.add_argument("--days", type=int, default=14, help="Janela em dias para consultas no PubMed (padrão: 14)")
    parser.add_argument("--dry-run", action="store_true", help="Executa a consulta sem gravar em updates/weekly_log.md")
    parser.add_argument("--record-empty", action="store_true", help="Registra ciclo no weekly_log.md mesmo se 0 itens novos")
    parser.add_argument("--output-json", type=Path, default=None, help="Salva relatório estruturado em JSON")
    parser.add_argument("--github-output", action="store_true", help="Grava contadores em $GITHUB_OUTPUT")
    args = parser.parse_args()

    run_dt = dt.datetime.now(dt.timezone.utc)
    run_date = run_dt.strftime("%Y-%m-%d")

    pubmed_items, pubmed_statuses = query_pubmed(days=args.days)
    web_items, web_statuses = query_web_sources()

    all_items = pubmed_items + web_items
    all_statuses = pubmed_statuses + web_statuses

    seen_ids = load_seen_ids()
    deduped_new: list[MedicalUpdateItem] = []
    batch_seen: set[str] = set()

    for item in all_items:
        if item.item_id in seen_ids or item.item_id in batch_seen:
            continue
        batch_seen.add(item.item_id)
        deduped_new.append(item)

    section_md = format_markdown_section(run_date, args.days, deduped_new, all_statuses)

    log_updated = False
    if not args.dry_run and (deduped_new or args.record_empty):
        ensure_weekly_log_header()
        with WEEKLY_LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(section_md)
        save_seen_ids(seen_ids | batch_seen)
        log_updated = True

    report = {
        "run_date": run_date,
        "days": args.days,
        "total_scanned": len(all_items),
        "new_items_count": len(deduped_new),
        "log_updated": log_updated,
        "new_items": [asdict(i) for i in deduped_new],
        "sources": all_statuses,
        "markdown_section": section_md,
    }

    if args.output_json:
        args.output_json.parent.mkdir(parents=True, exist_ok=True)
        args.output_json.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.github_output and os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as fh:
            fh.write(f"run_date={run_date}\n")
            fh.write(f"new_items_count={len(deduped_new)}\n")
            fh.write(f"log_updated={'true' if log_updated else 'false'}\n")

    print(
        json.dumps(
            {
                "run_date": run_date,
                "total_scanned": len(all_items),
                "new_items_count": len(deduped_new),
                "log_updated": log_updated,
                "sources_checked": len(all_statuses),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
