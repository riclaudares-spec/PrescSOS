#!/usr/bin/env python3
"""Incrementa a versão do cache no public/sw.js (pressos-v<N>), sincroniza
public/version.json e gera o pacote distribuível ricardo_pwa.zip para GitHub Releases.

Uso:
  python3 scripts/bump_sw_version.py                 # incrementa vN -> v(N+1) e gera dist/ricardo_pwa.zip
  python3 scripts/bump_sw_version.py --no-bump       # mantém versão atual e apenas gera o ZIP
  python3 scripts/bump_sw_version.py --set-version 152
  python3 scripts/bump_sw_version.py --zip-out dist/ricardo_pwa.zip --github-output
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = REPO_ROOT / "public"
SW_PATH = PUBLIC_DIR / "sw.js"
VERSION_JSON_PATH = PUBLIC_DIR / "version.json"

CACHE_PATTERN = re.compile(r"(const\s+CACHE_NAME\s*=\s*['\"](?:pressos|prescsos)-v)(\d+)(['\"];)")

README_IN_ZIP = """PRESCSOS — PRESCRIÇÕES CLÍNICAS (PWA OFFLINE)
Dr. Ricardo Laudares S. Zordan — CRM 293854/SP
==============================================================

VERSÃO DO PACOTE: {tag} (cache: {cache_name})
CONTEÚDO: {cards_count} prescrições clínicas • {exams_count} folhas de exames TUSS
GERADO EM: {updated_at}

ACESSO ONLINE PERMANENTE (GOOGLE CHROME)
----------------------------------------
https://riclaudares-spec.github.io/PrescSOS/

PÁGINA DE INSTALAÇÃO E DOWNLOADS
--------------------------------
https://riclaudares-spec.github.io/PrescSOS/download.html
https://github.com/riclaudares-spec/PrescSOS/releases/latest

COMO USAR ESTE PACOTE ZIP
-------------------------
1. Extraia todos os arquivos desta pasta mantendo as subpastas icons/ e assets/.
2. Para uso como PWA instalável (offline-first com Service Worker), sirva a
   pasta por HTTPS (GitHub Pages, Netlify, Cloudflare Pages ou servidor local
   em http://localhost).
3. Para abrir rapidamente no computador sem servidor, basta abrir index.html
   no Google Chrome ou Edge.

INSTALAÇÃO NO CELULAR (PELA URL HTTPS)
--------------------------------------
- Android (Chrome): abra o link -> menu ⋮ -> "Instalar aplicativo".
- iPhone / iPad (Safari): abra o link -> Compartilhar -> "Adicionar à Tela de Início".
- Desktop (Chrome / Edge): clique no ícone de instalação na barra de endereços.
"""


def read_current_build() -> tuple[str, int]:
    if not SW_PATH.exists():
        raise FileNotFoundError(f"Service Worker não encontrado: {SW_PATH}")
    text = SW_PATH.read_text(encoding="utf-8")
    match = CACHE_PATTERN.search(text)
    if not match:
        raise ValueError(
            f"Não foi possível localizar CACHE_NAME no formato 'pressos-v<N>' em {SW_PATH}"
        )
    return text, int(match.group(2))


def update_sw_and_version(build_number: int, sw_text: str, write_files: bool) -> dict:
    now_iso = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    cache_name = f"pressos-v{build_number}"
    version_str = str(build_number)
    tag_str = f"v{build_number}"

    existing_meta: dict = {}
    if VERSION_JSON_PATH.exists():
        try:
            existing_meta = json.loads(VERSION_JSON_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            existing_meta = {}

    cards_count = int(existing_meta.get("cardsCount", 675))
    exams_count = int(existing_meta.get("examsCount", 180))

    if write_files:
        new_sw_text, count = CACHE_PATTERN.subn(
            rf"const CACHE_NAME = 'pressos-v{build_number}';",
            sw_text,
            count=1,
        )
        if count != 1:
            raise RuntimeError("Falha ao atualizar CACHE_NAME em public/sw.js")
        SW_PATH.write_text(new_sw_text, encoding="utf-8")

        meta = {
            "app": "PrescSOS",
            "version": version_str,
            "tag": tag_str,
            "buildNumber": build_number,
            "cacheName": cache_name,
            "cardsCount": cards_count,
            "examsCount": exams_count,
            "updatedAt": now_iso,
            "author": "Dr. Ricardo Laudares S. Zordan — CRM 293854/SP",
            "repository": "https://github.com/riclaudares-spec/PrescSOS",
        }
        VERSION_JSON_PATH.write_text(
            json.dumps(meta, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        return meta

    if (
        existing_meta.get("buildNumber") == build_number
        and existing_meta.get("cacheName") == cache_name
        and existing_meta.get("tag") == tag_str
    ):
        return existing_meta

    meta = {
        "app": "PrescSOS",
        "version": version_str,
        "tag": tag_str,
        "buildNumber": build_number,
        "cacheName": cache_name,
        "cardsCount": cards_count,
        "examsCount": exams_count,
        "updatedAt": existing_meta.get("updatedAt", now_iso),
        "author": "Dr. Ricardo Laudares S. Zordan — CRM 293854/SP",
        "repository": "https://github.com/riclaudares-spec/PrescSOS",
    }
    VERSION_JSON_PATH.write_text(
        json.dumps(meta, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return meta


def build_pwa_zip(zip_out: Path, meta: dict) -> tuple[Path, int, str]:
    zip_out.parent.mkdir(parents=True, exist_ok=True)
    files_to_include: list[Path] = []
    for path in sorted(PUBLIC_DIR.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(PUBLIC_DIR)
        if rel.parts[0] == "releases" or rel.name.startswith("."):
            continue
        files_to_include.append(path)

    with zipfile.ZipFile(zip_out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for file_path in files_to_include:
            arcname = f"ricardo_pwa/{file_path.relative_to(PUBLIC_DIR).as_posix()}"
            zf.write(file_path, arcname=arcname)

        readme_text = README_IN_ZIP.format(
            tag=meta["tag"],
            cache_name=meta["cacheName"],
            cards_count=meta.get("cardsCount", 675),
            exams_count=meta.get("examsCount", 180),
            updated_at=meta["updatedAt"],
        )
        zf.writestr("ricardo_pwa/LEIA-ME_INSTALACAO.txt", readme_text.encode("utf-8"))

    sha256 = hashlib.sha256(zip_out.read_bytes()).hexdigest()
    size_bytes = zip_out.stat().st_size
    return zip_out, size_bytes, sha256


def write_github_outputs(outputs: dict[str, str]) -> None:
    gh_out = os.environ.get("GITHUB_OUTPUT")
    if not gh_out:
        return
    with open(gh_out, "a", encoding="utf-8") as fh:
        for key, value in outputs.items():
            fh.write(f"{key}={value}\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="Versiona o Service Worker do PrescSOS e empacota ricardo_pwa.zip")
    parser.add_argument("--no-bump", action="store_true", help="Não incrementa o número da versão; apenas empacota o ZIP")
    parser.add_argument("--set-version", type=int, default=None, help="Define explicitamente o número da versão do cache (N)")
    parser.add_argument("--zip-out", type=Path, default=REPO_ROOT / "dist" / "ricardo_pwa.zip", help="Caminho de saída do ZIP")
    parser.add_argument("--skip-zip", action="store_true", help="Apenas atualiza sw.js e version.json sem gerar ZIP")
    parser.add_argument("--github-output", action="store_true", help="Grava variáveis de saída em $GITHUB_OUTPUT")
    args = parser.parse_args()

    sw_text, current_build = read_current_build()
    if args.set_version is not None:
        target_build = args.set_version
        write_files = True
    elif args.no_bump:
        target_build = current_build
        write_files = False
    else:
        target_build = current_build + 1
        write_files = True

    meta = update_sw_and_version(target_build, sw_text, write_files=write_files)

    result = {
        "version": meta["version"],
        "tag": meta["tag"],
        "build_number": str(meta["buildNumber"]),
        "cache_name": meta["cacheName"],
        "cards_count": str(meta.get("cardsCount", 675)),
        "exams_count": str(meta.get("examsCount", 180)),
        "updated_at": meta["updatedAt"],
    }

    if not args.skip_zip:
        zip_path, zip_size, zip_sha = build_pwa_zip(args.zip_out, meta)
        result["zip_path"] = str(zip_path)
        result["zip_size_bytes"] = str(zip_size)
        result["zip_sha256"] = zip_sha

    if args.github_output:
        write_github_outputs(result)

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
