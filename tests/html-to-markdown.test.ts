// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { htmlToMarkdown, shouldConvertHtml } from '../src/core/html-to-markdown.ts';

/**
 * Les fixtures sont des collages reels, pas des fragments idealises : attributs
 * non quotes, retours a la ligne durs au milieu des paragraphes et des
 * attributs, `<o:p>` vides, `<span lang=FR>` inutiles, rafales d'insecables.
 * C'est exactement ce que le presse-papiers livre.
 *
 * L'insecable est declare par point de code : aucun caractere invisible
 * litteral dans le source.
 */
const NBSP = ' ';

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

/**
 * Word 365, deux niveaux d'imbrication, dont une liste ordonnee.
 *
 * Le commentaire conditionnel est place ENTRE deux paragraphes et non en tete :
 * un commentaire place avant le premier element est rattache au `#document` par
 * l'analyseur HTML, hors de `documentElement`, et disparaitrait donc meme sans
 * elagage. Ici il atterrit bien dans le `<body>`, ce qui rend le test reel.
 */
const WORD_LIST =
  '<html xmlns:o="urn:schemas-microsoft-com:office:office"\n' +
  'xmlns:w="urn:schemas-microsoft-com:office:word">\n' +
  '<head><meta http-equiv=Content-Type content="text/html; charset=utf-8">\n' +
  '<meta name=Generator content="Microsoft Word 15">\n' +
  '<style><!-- p.MsoNormal {margin:0cm;font-size:11.0pt} --></style>\n' +
  '</head>\n' +
  '<body lang=FR style=\'tab-interval:35.4pt\'>\n' +
  '<div class=WordSection1>\n' +
  '<p class=MsoNormal>Points a traiter<o:p></o:p></p>\n' +
  '<!--[if gte mso 9]><xml>\n' +
  ' <o:OfficeDocumentSettings>\n' +
  '  <o:AllowPNG/>\n' +
  ' </o:OfficeDocumentSettings>\n' +
  '</xml><![endif]-->\n' +
  '<p class=MsoListParagraphCxSpFirst style=\'margin-left:36.0pt;text-indent:-18.0pt;\n' +
  'mso-list:l0 level1 lfo1\'><![if !supportLists]><span style=\'font-family:Symbol;\n' +
  'mso-fareast-font-family:Symbol\'><span style=\'mso-list:Ignore\'>·<span\n' +
  'style=\'font:7.0pt "Times New Roman"\'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span></span></span><![endif]><span\n' +
  'lang=FR>Premier\n' +
  'point<o:p></o:p></span></p>\n' +
  '<p class=MsoListParagraphCxSpMiddle style=\'margin-left:72.0pt;text-indent:-18.0pt;\n' +
  'mso-list:l0 level2 lfo1\'><![if !supportLists]><span style=\'font-family:"Courier New"\'><span\n' +
  'style=\'mso-list:Ignore\'>o<span style=\'font:7.0pt "Times New Roman"\'>&nbsp;&nbsp;</span></span></span><![endif]><span\n' +
  'lang=FR>Sous-point&nbsp;imbrique<o:p></o:p></span></p>\n' +
  '<p class=MsoListParagraphCxSpLast style=\'margin-left:36.0pt;text-indent:-18.0pt;\n' +
  'mso-list:l1 level1 lfo2\'><![if !supportLists]><span style=\'mso-list:Ignore\'>1.<span\n' +
  'style=\'font:7.0pt "Times New Roman"\'>&nbsp;&nbsp;&nbsp;</span></span><![endif]><span\n' +
  'lang=FR>Etape une<o:p></o:p></span></p>\n' +
  '</div>\n' +
  '</body>\n' +
  '</html>';

/** Outlook : cascade de `<div>` sans semantique, dont des vides, et insecables. */
const OUTLOOK =
  '<div dir="ltr">\n' +
  '<div style="font-family:Calibri,Helvetica,sans-serif;font-size:11pt;color:rgb(0,0,0)">\n' +
  '<div></div>\n' +
  '<div>Bonjour&nbsp;Charles,</div>\n' +
  '<div><br></div>\n' +
  '<div>Le&nbsp;&nbsp;&nbsp;rendez-vous&nbsp;est&nbsp;confirme&nbsp;pour&nbsp;mardi.</div>\n' +
  '<div><br></div>\n' +
  '<div></div>\n' +
  '<div>Cordialement,<br>\n' +
  'Marie</div>\n' +
  '</div>\n' +
  '</div>';

/** Excel : styles partout, aucun `<th>`, un `<col>`, des attributs `x:`. */
const EXCEL =
  '<table border=0 cellpadding=0 cellspacing=0 width=192 style=\'border-collapse:\n' +
  ' collapse;width:144pt\'>\n' +
  ' <col width=96 span=2 style=\'width:72pt\'>\n' +
  ' <tr height=20 style=\'height:15.0pt\'>\n' +
  '  <td height=20 class=xl65 width=96 style=\'height:15.0pt;width:72pt\'>Client</td>\n' +
  '  <td class=xl65 width=96 style=\'width:72pt\'>Montant</td>\n' +
  ' </tr>\n' +
  ' <tr height=20 style=\'height:15.0pt\'>\n' +
  '  <td height=20 class=xl66 style=\'height:15.0pt\'>Acme&nbsp;SARL</td>\n' +
  '  <td class=xl67 align=right x:num>1250</td>\n' +
  ' </tr>\n' +
  '</table>';

/** Page web : titres, paragraphe, lien, gras/italique, bloc de code. */
const WEB =
  '<h1>Guide de depart</h1>\n' +
  '<p>Un <b>exemple</b> avec de l\'<i>italique</i> et un\n' +
  '<a href="https://example.com/doc">lien</a>.</p>\n' +
  '<h2>Installation</h2>\n' +
  '<pre><code>npm install\nnpm run dev</code></pre>\n' +
  '<blockquote><p>Citation sur deux\nlignes.</p></blockquote>\n' +
  '<hr>\n' +
  '<ul><li>Alpha<ul><li>Alpha bis</li></ul></li><li>Beta</li></ul>\n' +
  '<ol><li>Un</li><li>Deux</li></ol>\n' +
  '<p>En ligne : <code>const x = 1;</code></p>';

/* ------------------------------------------------------------------ */
/* Word                                                                */
/* ------------------------------------------------------------------ */

describe('collage Word', () => {
  it('reconstruit une vraie liste Markdown a partir des pseudo-listes mso-list', () => {
    expect(htmlToMarkdown(WORD_LIST)).toBe(
      [
        'Points a traiter',
        '',
        '- Premier point',
        `  - Sous-point${NBSP}imbrique`,
        '',
        '1. Etape une',
      ].join('\n'),
    );
  });

  it('fait disparaitre entierement le commentaire conditionnel Office', () => {
    const out = htmlToMarkdown(WORD_LIST);
    expect(out).not.toContain('xml');
    expect(out).not.toContain('OfficeDocumentSettings');
    expect(out).not.toContain('AllowPNG');
    expect(out).not.toContain('mso');
    expect(out).not.toContain('endif');
  });

  it('retire les faux marqueurs de puce sans les laisser dans le texte', () => {
    const out = htmlToMarkdown(WORD_LIST);
    // La puce Symbol et la puce Courier ne doivent pas survivre comme texte.
    expect(out).not.toContain('·');
    expect(out).not.toContain('- o ');
    // Le `1.` de Word est reconstruit, pas recopie : un seul `1.` en sortie.
    expect(out.split('1.')).toHaveLength(2);
  });

  it('deduit le type de liste du marqueur retire', () => {
    const ordonnee =
      '<p style=\'mso-list:l0 level1 lfo1\'><span style=\'mso-list:Ignore\'>a.<span>&nbsp;&nbsp;</span></span>Alpha</p>' +
      '<p style=\'mso-list:l0 level1 lfo1\'><span style=\'mso-list:Ignore\'>b.<span>&nbsp;&nbsp;</span></span>Beta</p>';
    expect(htmlToMarkdown(ordonnee)).toBe('1. Alpha\n2. Beta');

    const puces =
      '<p style=\'mso-list:l0 level1 lfo1\'><span style=\'mso-list:Ignore\'>§<span>&nbsp;</span></span>Alpha</p>' +
      '<p style=\'mso-list:l0 level1 lfo1\'><span style=\'mso-list:Ignore\'>-<span>&nbsp;</span></span>Beta</p>';
    expect(htmlToMarkdown(puces)).toBe('- Alpha\n- Beta');
  });

  it('ne traite pas la puce « o » de Word comme la lettre d\'une liste ordonnee', () => {
    const html =
      '<p style=\'mso-list:l0 level1 lfo1\'><span style=\'mso-list:Ignore\'>o<span>&nbsp;&nbsp;</span></span>Alpha</p>';
    expect(htmlToMarkdown(html)).toBe('- Alpha');
  });

  it('ramene a zero une selection partielle commencant a level3', () => {
    // Sans normalisation, 4 espaces d'indentation seraient lus par Markdown
    // comme un bloc de code.
    const html =
      '<p style=\'mso-list:l0 level3 lfo1\'><span style=\'mso-list:Ignore\'>·<span>&nbsp;</span></span>Profond</p>' +
      '<p style=\'mso-list:l0 level4 lfo1\'><span style=\'mso-list:Ignore\'>·<span>&nbsp;</span></span>Plus profond</p>';
    expect(htmlToMarkdown(html)).toBe('- Profond\n  - Plus profond');
  });

  it('reconnait une liste Word portant la classe MsoListParagraph sans niveau', () => {
    const html =
      '<p class=MsoListParagraph><span style=\'mso-list:Ignore\'>·<span>&nbsp;</span></span>Unique</p>';
    expect(htmlToMarkdown(html)).toBe('- Unique');
  });

  it('n\'emet pas de paragraphe pour un <o:p> vide ni pour un <span lang> inutile', () => {
    const html = '<p class=MsoNormal><span lang=FR><o:p>&nbsp;</o:p></span></p><p>Reste</p>';
    expect(htmlToMarkdown(html)).toBe('Reste');
  });
});

/* ------------------------------------------------------------------ */
/* Outlook                                                             */
/* ------------------------------------------------------------------ */

describe('collage Outlook', () => {
  it('ne cree pas un paragraphe par <div> vide et normalise les insecables', () => {
    expect(htmlToMarkdown(OUTLOOK)).toBe(
      [
        `Bonjour${NBSP}Charles,`,
        '',
        `Le rendez-vous${NBSP}est${NBSP}confirme${NBSP}pour${NBSP}mardi.`,
        '',
        'Cordialement,',
        'Marie',
      ].join('\n'),
    );
  });

  it('replie une rafale d\'insecables en un espace simple', () => {
    expect(htmlToMarkdown('<p>a&nbsp;&nbsp;&nbsp;b</p>')).toBe('a b');
  });

  it('conserve une insecable isolee entre deux mots', () => {
    expect(htmlToMarkdown('<p>10&nbsp;h</p>')).toBe(`10${NBSP}h`);
  });

  it('ramene a un espace simple une insecable qui n\'est pas entre deux mots', () => {
    expect(htmlToMarkdown('<p>fin&nbsp;: suite</p>')).toBe('fin : suite');
  });
});

/* ------------------------------------------------------------------ */
/* Excel                                                               */
/* ------------------------------------------------------------------ */

describe('collage Excel', () => {
  it('ne garde que la structure du tableau', () => {
    expect(htmlToMarkdown(EXCEL)).toBe(
      [
        '| Client | Montant |',
        '| --- | --- |',
        `| Acme${NBSP}SARL | 1250 |`,
      ].join('\n'),
    );
  });

  it('echappe un | litteral pour ne pas couper la cellule', () => {
    const html = '<table><tr><td>a|b</td><td>c</td></tr></table>';
    expect(htmlToMarkdown(html)).toBe('| a\\|b | c |\n| --- | --- |');
  });

  it('complete les lignes courtes pour garder un tableau rectangulaire', () => {
    const html = '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td></tr></table>';
    expect(htmlToMarkdown(html)).toBe('| A | B |\n| --- | --- |\n| 1 |  |');
  });

  it('ignore les lignes d\'un tableau imbrique de mise en page', () => {
    const html =
      '<table><tr><td>Externe<table><tr><td>Interne</td></tr></table></td></tr></table>';
    const out = htmlToMarkdown(html);
    expect(out).toBe('| Externe Interne |\n| --- |');
  });
});

/* ------------------------------------------------------------------ */
/* Page web                                                            */
/* ------------------------------------------------------------------ */

describe('collage web', () => {
  it('rend titres, paragraphe, lien, emphases, code et listes', () => {
    expect(htmlToMarkdown(WEB)).toBe(
      [
        '# Guide de depart',
        '',
        "Un **exemple** avec de l'*italique* et un [lien](https://example.com/doc).",
        '',
        '## Installation',
        '',
        '```',
        'npm install',
        'npm run dev',
        '```',
        '',
        '> Citation sur deux lignes.',
        '',
        '---',
        '',
        '- Alpha',
        '  - Alpha bis',
        '- Beta',
        '',
        '1. Un',
        '2. Deux',
        '',
        'En ligne : `const x = 1;`',
      ].join('\n'),
    );
  });

  it('accepte un fragment sans <html> ni <body>', () => {
    expect(htmlToMarkdown('<b>gras</b> et <i>ital</i>')).toBe('**gras** et *ital*');
  });

  it('rejette un lien a scheme non autorise en gardant son libelle', () => {
    const html = '<p><a href="javascript:alert(1)">cliquez</a></p>';
    expect(htmlToMarkdown(html)).toBe('cliquez');
  });

  it('retire les caracteres de controle avant d\'examiner le scheme', () => {
    // Le navigateur ignore tabulations et retours a la ligne dans une URL. Si
    // on ne faisait pas de meme, `ht<TAB>tps:` passerait pour un scheme inconnu
    // ici -- et un `java<TAB>script:` y passerait aussi, puis redeviendrait
    // actif a l'usage. Ce test echoue si la boucle de nettoyage disparait.
    expect(htmlToMarkdown('<p><a href="ht\ttps://example.com/x">ok</a></p>')).toBe(
      '[ok](https://example.com/x)',
    );
    expect(htmlToMarkdown('<p><a href="java\tscript:alert(1)">cliquez</a></p>')).toBe('cliquez');
  });

  it('garde un lien relatif', () => {
    expect(htmlToMarkdown('<p><a href="/page?a=1">ici</a></p>')).toBe('[ici](/page?a=1)');
  });

  it('encadre de <...> une cible contenant un espace au lieu de l\'amputer', () => {
    expect(htmlToMarkdown('<p><a href="/mon fichier.pdf">doc</a></p>')).toBe(
      '[doc](</mon fichier.pdf>)',
    );
  });

  it('traverse une enveloppe en ligne qui contient des blocs', () => {
    // Google Docs enrobe tout le collage dans un <b> neutralise par son style.
    // Sans traversee, titres et listes seraient aplatis en un paragraphe gras.
    const html =
      '<b style="font-weight:normal" id="docs-internal-guid-1">' +
      '<h1>Titre</h1><p>Texte</p><ul><li>a</li><li>b</li></ul></b>';
    expect(htmlToMarkdown(html)).toBe('# Titre\n\nTexte\n\n- a\n- b');
  });

  it('fusionne deux emphases adjacentes de meme type', () => {
    // Word decoupe ses runs : `**Bon****jour**` n'est pas une emphase valide.
    expect(htmlToMarkdown('<p><b>Bon</b><b>jour</b></p>')).toBe('**Bonjour**');
    expect(htmlToMarkdown('<p><i>Bon</i><i>jour</i></p>')).toBe('*Bonjour*');
  });

  it('ne melange pas un gras et un italique adjacents', () => {
    expect(htmlToMarkdown('<p><b>gras</b><i>ital</i></p>')).toBe('**gras***ital*');
  });

  it('ne fusionne pas un asterisque echappe avec une emphase suivante', () => {
    expect(htmlToMarkdown('<p>2 *<i>ital</i></p>')).toBe('2 \\**ital*');
  });

  it('traverse un <form> au lieu d\'effacer le collage', () => {
    // Certaines pages enveloppent tout leur corps dans un formulaire.
    const html = '<form action="/x"><h2>Titre</h2><p>Texte</p><input value="parasite"></form>';
    expect(htmlToMarkdown(html)).toBe('## Titre\n\nTexte');
  });

  it('accepte une numerotation Word multiniveau comme liste ordonnee', () => {
    const html =
      '<p style=\'mso-list:l0 level1 lfo1\'><span style=\'mso-list:Ignore\'>1.1.<span>&nbsp;</span></span>Alpha</p>';
    expect(htmlToMarkdown(html)).toBe('1. Alpha');
  });

  it('rejette les blancs de bord d\'une emphase hors des marqueurs', () => {
    // Word emet `<b>mot </b>suite` : `**mot **suite` n'est pas une emphase.
    expect(htmlToMarkdown('<p><b>mot </b>suite</p>')).toBe('**mot** suite');
    expect(htmlToMarkdown('<p>a<b><span> </span></b>b</p>')).toBe('a b');
    expect(htmlToMarkdown('<p>a<b><o:p></o:p></b>b</p>')).toBe('ab');
  });

  it('allonge le delimiteur du code en ligne qui contient un accent grave', () => {
    expect(htmlToMarkdown('<p><code>a `b` c</code></p>')).toBe('``a `b` c``');
  });

  it('n\'echappe rien a l\'interieur d\'un bloc de code', () => {
    const html = '<pre>let a = b * c;\nconst t = [x_1];</pre>';
    expect(htmlToMarkdown(html)).toBe('```\nlet a = b * c;\nconst t = [x_1];\n```');
  });

  it('replie les retours a la ligne durs d\'un paragraphe', () => {
    expect(htmlToMarkdown('<p>une phrase\n   coupee en deux</p>')).toBe('une phrase coupee en deux');
  });

  it('respecte un <br> comme retour a la ligne', () => {
    expect(htmlToMarkdown('<p>a<br>b</p>')).toBe('a\nb');
  });

  it('accepte un parseur injecte', () => {
    expect(htmlToMarkdown('<p>injecte</p>', { parser: new DOMParser() })).toBe('injecte');
  });

  it('rend une chaine vide pour une entree vide', () => {
    expect(htmlToMarkdown('')).toBe('');
  });
});

/* ------------------------------------------------------------------ */
/* Securite                                                            */
/* ------------------------------------------------------------------ */

describe('securite : le HTML colle n\'atteint jamais le DOM', () => {
  it('supprime <script> et n\'expose aucun attribut evenementiel', () => {
    const html =
      '<p>Avant</p><script>alert(1)</script>' +
      '<img src=x onerror="alert(1)">' +
      '<div onclick="alert(1)">Apres</div>';
    const out = htmlToMarkdown(html);
    expect(out).not.toContain('alert(1)');
    expect(out).not.toContain('onerror');
    expect(out).not.toContain('onclick');
    expect(out).toBe('Avant\n\nApres');
  });

  it('supprime style, meta et link sans laisser de texte', () => {
    const html =
      '<meta charset="utf-8"><link rel=stylesheet href="/x.css">' +
      '<style>p{color:red}</style><p>Seul</p>';
    expect(htmlToMarkdown(html)).toBe('Seul');
  });

  it('ne renvoie aucune balise meme sur un HTML encode dans le texte', () => {
    const out = htmlToMarkdown('<p>&lt;script&gt;alert(2)&lt;/script&gt;</p>');
    // Le texte source redevient `<script>` : on l'echappe pour qu'il ne
    // redevienne pas du HTML actif si ce Markdown est rendu ailleurs.
    expect(out).toBe('\\<script>alert(2)\\</script>');
  });

  it('echappe les caracteres actifs en Markdown presents dans le texte', () => {
    const html = '<p>2 * 3 et mon_fichier_v_2 et [note] et `brut`</p>';
    expect(htmlToMarkdown(html)).toBe(
      '2 \\* 3 et mon\\_fichier\\_v\\_2 et \\[note\\] et \\`brut\\`',
    );
  });
});

/* ------------------------------------------------------------------ */
/* shouldConvertHtml                                                   */
/* ------------------------------------------------------------------ */

describe('shouldConvertHtml', () => {
  it('refuse une chaine vide ou blanche', () => {
    expect(shouldConvertHtml('')).toBe(false);
    expect(shouldConvertHtml('   \n  ')).toBe(false);
  });

  it('refuse un HTML sans contenu textuel', () => {
    expect(shouldConvertHtml('<p></p>')).toBe(false);
    expect(shouldConvertHtml('<div><div></div></div>')).toBe(false);
    expect(shouldConvertHtml('<p>&nbsp;&nbsp;</p>')).toBe(false);
  });

  it('refuse un HTML dont le seul texte est hors contenu', () => {
    expect(shouldConvertHtml('<style>p{color:red}</style>')).toBe(false);
    expect(shouldConvertHtml('<p><script>alert(1)</script></p>')).toBe(false);
    expect(
      shouldConvertHtml('<p><!--[if gte mso 9]><xml><o:AllowPNG/></xml><![endif]--></p>'),
    ).toBe(false);
  });

  it('refuse une structure sans texte, meme si elle produirait du Markdown', () => {
    // `<hr>` rend `---` et un tableau vide rend une carcasse : non vide, mais
    // sans contenu. La decision porte sur les blocs qui portent du texte.
    expect(shouldConvertHtml('<hr>')).toBe(false);
    expect(shouldConvertHtml('<table><tr><td></td><td></td></tr></table>')).toBe(false);
    expect(htmlToMarkdown('<table><tr><td></td><td></td></tr></table>')).toBe('');
  });

  it('refuse du texte brut sans balise : la saveur text/plain suffit', () => {
    expect(shouldConvertHtml('Bonjour Charles')).toBe(false);
  });

  it('accepte un HTML porteur de contenu', () => {
    expect(shouldConvertHtml('<p>Bonjour</p>')).toBe(true);
  });

  it('est coherent avec htmlToMarkdown sur toutes les fixtures', () => {
    for (const fixture of [WORD_LIST, OUTLOOK, EXCEL, WEB]) {
      expect(shouldConvertHtml(fixture)).toBe(true);
      expect(htmlToMarkdown(fixture)).not.toBe('');
    }
  });
});
