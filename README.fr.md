# BISO Terminal

[![CI](https://github.com/senzgrc/bisoterminal/actions/workflows/ci.yml/badge.svg)](https://github.com/senzgrc/bisoterminal/actions/workflows/ci.yml)
[![Licence : MIT](https://img.shields.io/badge/licence-MIT-ff9900.svg)](LICENSE)
![Node.js 24+](https://img.shields.io/badge/node-24%2B-ff9900.svg)

[English](README.md) · **Français**

**Un terminal de renseignement sur les menaces, de style Bloomberg et hébergé chez vous, pour les responsables de la sécurité de l'information d'une unité d'affaires (BISO).** Il réunit des sources publiques gratuites sur les vulnérabilités, l'actualité, les fuites liées aux rançongiciels et la réglementation dans un seul écran, piloté au clavier et classé selon votre secteur.

**[Site Web](https://bisoterminal.pages.dev/fr/) · [Documentation](https://bisoterminal.pages.dev/fr/docs/) · [Guide d'exploitation (en anglais)](docs/GUIDE.md)**

![Les quatre volets de BISO Terminal : bulletin du jour, vulnérabilités, actualité et radar sectoriel](docs/images/hero-grid.png)

## Ce qu'il fait

- **Bulletin du jour :** l'essentiel de la journée, des actions suggérées et des points à présenter à la direction.
- **Vulnérabilités :** CISA KEV, NVD, EPSS et avis de sécurité, classés selon votre secteur, avec les échéances.
- **Actualité et recherche :** 30 sources de sécurité dans un seul fil.
- **Veille réglementaire :** Québec, Canada, Union européenne et États-Unis.
- **Volet « dark » :** les victimes de rançongiciels recensées par des sites publics, et un outil local qui masque les secrets dans un texte ayant fuité. Il ne se connecte jamais à Tor.
- **Graphiques :** 10 graphiques, dont l'évolution des CVE depuis 2020.
- **Notes et tâches privées**, conservées sur votre ordinateur.

Cinq secteurs sont prêts à l'emploi : finance et assurance, santé, technologie, énergie et commerce de détail. L'interface est offerte en français (Canada) et en anglais. L'utilisation est gratuite et ne demande aucune clé d'API.

Ce n'est ni un SIEM, ni un analyseur de vulnérabilités, ni un service à plusieurs utilisateurs, ni un avis juridique.

| Graphiques | Veille réglementaire |
| --- | --- |
| ![Évolution des CVE et chiffres clés](docs/images/charts-observatory.png) | ![Changements juridiques par région](docs/images/regulatory-watch.png) |

## Démarrage rapide

Il vous faut Docker.

```bash
git clone https://github.com/senzgrc/bisoterminal.git
cd bisoterminal
docker compose up -d --build
```

Ouvrez **http://localhost:3000**. La première synchronisation démarre d'elle-même. Appuyez sur `F7` pour choisir votre secteur, et sur `EN / FR` pour changer de langue.

## Sécurité et vie privée

- **Aucune connexion par mot de passe, volontairement :** l'outil est conçu pour une seule personne et n'accepte que les connexions du même ordinateur. N'exposez pas son port.
- Tout texte provenant d'une source est jugé non fiable. Les conteneurs sont en lecture seule et ont des droits limités.
- Chaque changement est vérifié : types, tests, paquets vulnérables, secrets exposés et failles de l'image.
- Aucune télémétrie. Vos notes et vos tâches ne sont jamais envoyées. Le clavardage avec l'API Claude est facultatif, désactivé par défaut et plafonné ; [tout ce qui quitte votre ordinateur](docs/GUIDE.md#privacy-and-data-residency) est énuméré dans le guide.

Vous avez trouvé une faille ? Signalez-la en privé : [SECURITY.md](SECURITY.md).

## Comment il est construit

Next.js 16, React 19, TypeScript, Tailwind CSS 4 et la base SQLite intégrée à Node.js 24, dans deux conteneurs Docker : un pour l'application, un pour la synchronisation planifiée.

J'ai conçu et dirigé ce projet ; des agents de programmation IA m'ont aidé à le réaliser.

## Questions et contributions

Vos questions et vos idées sont les bienvenues : ouvrez une [discussion dans les « issues »](https://github.com/senzgrc/bisoterminal/issues) ou écrivez-moi sur [LinkedIn](https://www.linkedin.com/in/senadgracic/). Pour modifier le code, commencez par [CONTRIBUTING.md](CONTRIBUTING.md).

[Licence MIT](LICENSE) © 2026 Senad Gracic. Les données appartiennent à leurs sources, dont les conditions s'appliquent. Ce projet n'est pas affilié à Bloomberg L.P.
