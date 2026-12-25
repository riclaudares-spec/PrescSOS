# PrescSOS — Prescrições Clínicas (Web App + PWA Offline + Releases)

**Autor:** Dr. Ricardo Laudares S. Zordan — CRM 293854/SP  
**Uso:** PS • UPA • Ambulatório • Apoio Diagnóstico • PCR (AHA 2025) • Calculadoras Clínicas • Exames TUSS

---

## Links Oficiais

- **Web App no Google Chrome (GitHub Pages):** https://riclaudares-spec.github.io/PrescSOS/
- **Página Guiada de Download e Instalação (Android / iOS / Desktop):** https://riclaudares-spec.github.io/PrescSOS/download.html
- **Link Público de Download (Última Release — ZIP + PDF):** https://github.com/riclaudares-spec/PrescSOS/releases/latest
- **Histórico Semanal de Diretrizes Médicas:** [updates/weekly_log.md](updates/weekly_log.md)

---

## Arquitetura do Repositório

```text
PrescSOS/
├── public/
│   ├── index.html                    # App principal (PWA offline-first + aviso "Nova versão disponível")
│   ├── manifest.json                 # Manifesto PWA (standalone, ícones 192/512, shortcuts)
│   ├── sw.js                         # Service Worker com auto-update e controle de cache
│   ├── download.html                 # Página limpa de download e instalação guiada
│   ├── version.json                  # Metadados de versão sincronizados com sw.js
│   ├── pcr.html                      # Atalho direto: PCR — AHA 2025
│   ├── fluxograma-pcr.html           # Atalho direto: Fluxograma de PCR
│   ├── apoio-diagnostico.html        # Atalho direto: Apoio Diagnóstico
│   ├── assets/                       # Ícones PWA (192x192 e 512x512)
│   └── releases/
│       └── prescsos-guia.pdf         # Guia clínico completo em PDF A4
├── scripts/
│   ├── check_medical_updates.py      # Robô semanal (PubMed + PCDT/CONITEC + Sociedades Médicas BR)
│   └── bump_sw_version.py            # Incrementa versão do sw.js, atualiza version.json e gera prescsos-pwa.zip
├── updates/
│   ├── weekly_log.md                 # Histórico semanal rastreável de diretrizes com links oficiais
│   └── seen_items.json               # Controle de deduplicação entre execuções
└── .github/
    └── workflows/
        ├── deploy-pages-and-release.yml  # Publica site no GitHub Pages e atualiza GitHub Release
        └── weekly-medical-sync.yml       # Roda toda segunda-feira às 06:00 UTC (03:00 BRT)
```

---

## Como Atualizar o App

1. Edite `public/index.html` (ou atualize `public/releases/prescsos-guia.pdf`).
2. Execute `python3 scripts/bump_sw_version.py` para incrementar a versão do cache no `public/sw.js` e sincronizar `public/version.json`.
3. Faça commit e push em `main`.
4. O workflow **Deploy GitHub Pages & Update Release** publicará automaticamente:
   - O site atualizado no GitHub Pages (acionando o aviso **"Nova versão disponível"** para quem já instalou o PWA).
   - Uma nova **GitHub Release** com `prescsos-pwa.zip` e `prescsos-guia.pdf`.

## Monitoramento Médico Semanal

Toda segunda-feira às **06:00 UTC (03:00 BRT)**, o workflow `weekly-medical-sync.yml` executa `scripts/check_medical_updates.py`, consultando **PubMed (NCBI)**, **Ministério da Saúde (CONITEC/PCDT)** e **Sociedades Médicas Brasileiras** (SBC, SBD, SBP, SBPT, SBI, SBEM, ABRAMEDE). Novas diretrizes são registradas em `updates/weekly_log.md` e enviadas para revisão clínica via Pull Request (ou Issue), garantindo rastreabilidade e validação médica antes de alterar condutas.
