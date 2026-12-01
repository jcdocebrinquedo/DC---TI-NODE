'use strict';

const fs = require('node:fs');
const path = require('node:path');
const docx = require('docx');
const PDFDocument = require('pdfkit');
const { serviceOrdersDir, dataDir, BACKEND_ROOT } = require('../utils/paths');
const { ensureKryptoShareConnection, KRYPTO_SHARE_PATH } = require('../utils/network-share');
const { formatLocalDateTime, localTimestampSlug, localDateFolder } = require('../utils/local-date');
const { validationError } = require('../utils/app-error');

class ServiceOrderService {
  constructor() {
    this.logoPath = this._resolveLogoPath();
    this.historyFile = path.join(dataDir(), 'service_orders_history.json');
  }

  _readHistory() {
    try {
      if (fs.existsSync(this.historyFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.historyFile, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch (e) {
      console.error('[ServiceOrderService] Falha ao ler histórico:', e.message);
    }
    return [];
  }

  _writeHistory(list) {
    try {
      fs.writeFileSync(this.historyFile, JSON.stringify(list, null, 2), 'utf8');
    } catch (e) {
      console.error('[ServiceOrderService] Falha ao gravar histórico:', e.message);
    }
  }

  _saveToHistory(entry) {
    const history = this._readHistory();
    history.unshift(entry);
    // Mantém até 200 registros no histórico local
    if (history.length > 200) {
      history.length = 200;
    }
    this._writeHistory(history);
  }

  getHistory() {
    return this._readHistory();
  }

  getHistoryById(orderId) {
    const history = this._readHistory();
    return history.find(item => item.order_id === orderId) || null;
  }

  deleteHistory(orderId) {
    const history = this._readHistory();
    const filtered = history.filter(item => item.order_id !== orderId);
    this._writeHistory(filtered);
    return filtered.length < history.length;
  }

  _resolveLogoPath() {
    const candidates = [
      path.resolve(BACKEND_ROOT, '..', 'docs', 'logo.png'),
      path.resolve(BACKEND_ROOT, 'docs', 'logo.png'),
      path.resolve(BACKEND_ROOT, 'public', 'logo.png'),
      path.resolve(process.cwd(), 'docs', 'logo.png'),
      'd:\\Garoto de Programa\\DC---TI-NODE\\docs\\logo.png'
    ];

    for (const p of candidates) {
      if (fs.existsSync(p)) {
        return p;
      }
    }
    return null;
  }

  /**
   * Gera a Ordem de Serviço em DOCX, PDF, Markdown (.md) e Texto (.txt).
   * @param {{
   *   station_name: string,
   *   technician_name: string,
   *   user_name?: string,
   *   summary?: string,
   *   actions_performed: string[]
   * }} input
   */
  async generateOrder(input) {
    const station = (input.station_name || '').trim();
    const tech = (input.technician_name || '').trim();
    const user = (input.user_name || '').trim();
    const summary = (input.summary || '').trim();
    const actions = Array.isArray(input.actions_performed)
      ? input.actions_performed.filter(a => typeof a === 'string' && a.trim().length > 0)
      : [];

    if (!station) {
      throw validationError('O Nome da Estação é obrigatório para gerar a Ordem de Serviço.');
    }
    if (!tech) {
      throw validationError('O nome do Técnico Responsável é obrigatório.');
    }
    if (actions.length === 0) {
      throw validationError('A Descrição das Ações Realizadas deve conter pelo menos um item.');
    }

    const nowFormatted = formatLocalDateTime();
    const slug = localTimestampSlug();
    const safeStation = station.replace(/[^a-zA-Z0-9_-]/g, '_');
    const orderId = `OS-${safeStation}-${slug}`;

    const dateFolder = localDateFolder();
    if (!process.env.DCTI_OS_DIR || process.env.DCTI_OS_DIR.toLowerCase().startsWith(KRYPTO_SHARE_PATH.toLowerCase())) {
      await ensureKryptoShareConnection();
    }
    const baseDir = path.join(serviceOrdersDir(), dateFolder, orderId);
    fs.mkdirSync(baseDir, { recursive: true });

    const pdfFile = path.join(baseDir, `${orderId}.pdf`);

    // Gera exclusivamente o PDF com design profissional e logo
    await this._generatePdf({
      filePath: pdfFile,
      orderId,
      nowFormatted,
      station,
      tech,
      user,
      summary,
      actions
    });

    const result = {
      order_id: orderId,
      created_at_local: nowFormatted,
      station_name: station,
      technician_name: tech,
      user_name: user,
      summary,
      actions_performed: actions.map(a => a.trim()),
      order_dir: baseDir,
      markdown_path: '',
      txt_path: '',
      docx_path: '',
      pdf_path: pdfFile
    };

    this._saveToHistory(result);

    return result;
  }

  async _generateDocx({ filePath, orderId, nowFormatted, station, tech, user, summary, actions }) {
    const {
      Document,
      Packer,
      Paragraph,
      TextRun,
      Table,
      TableRow,
      TableCell,
      WidthType,
      AlignmentType,
      BorderStyle,
      ImageRun,
      ShadingType
    } = docx;

    const children = [];

    // Header com Logo e Título
    let headerLogoRun = null;
    if (this.logoPath && fs.existsSync(this.logoPath)) {
      try {
        const imgBuffer = fs.readFileSync(this.logoPath);
        headerLogoRun = new ImageRun({
          data: imgBuffer,
          transformation: {
            width: 140,
            height: 67
          }
        });
      } catch (err) {
        console.error('[ServiceOrder] Falha ao carregar logo para docx:', err.message);
      }
    }

    if (headerLogoRun) {
      children.push(
        new Paragraph({
          children: [headerLogoRun],
          alignment: AlignmentType.CENTER,
          spacing: { after: 140 }
        })
      );
    }

    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: 'ORDEM DE SERVIÇO INTERNA',
            bold: true,
            size: 32, // 16pt
            color: '0F172A',
            font: 'Segoe UI'
          })
        ],
        alignment: AlignmentType.CENTER,
        spacing: { after: 60 }
      }),
      new Paragraph({
        children: [
          new TextRun({
            text: 'DEPARTAMENTO CORPORATIVO DE TECNOLOGIA DA INFORMAÇÃO',
            bold: true,
            size: 18, // 9pt
            color: '2563EB',
            font: 'Segoe UI'
          })
        ],
        alignment: AlignmentType.CENTER,
        spacing: { after: 260 }
      })
    );

    // Tabela de Metadados / Informações do Atendimento
    const metaBorders = {
      top: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
      bottom: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
      left: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
      right: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' }
    };

    const makeMetaCell = (label, val, widthPercent) => new TableCell({
      width: { size: widthPercent, type: WidthType.PERCENTAGE },
      borders: metaBorders,
      shading: { fill: 'F8FAFC', type: ShadingType.CLEAR },
      margins: { top: 100, bottom: 100, left: 140, right: 140 },
      children: [
        new Paragraph({
          children: [
            new TextRun({ text: `${label}: `, bold: true, size: 19, color: '475569', font: 'Segoe UI' }),
            new TextRun({ text: val || '—', size: 19, color: '0F172A', font: 'Segoe UI' })
          ]
        })
      ]
    });

    const metaRows = [
      new TableRow({
        children: [
          makeMetaCell('Protocolo Interno', orderId, 50),
          makeMetaCell('Data/Hora Local', nowFormatted, 50)
        ]
      }),
      new TableRow({
        children: [
          makeMetaCell('Estação (Hostname)', station, 50),
          makeMetaCell('Técnico Responsável', tech, 50)
        ]
      })
    ];

    if (user) {
      metaRows.push(
        new TableRow({
          children: [
            makeMetaCell('Usuário Solicitante', user, 100)
          ]
        })
      );
    }

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: metaRows
      }),
      new Paragraph({ spacing: { after: 240 } })
    );

    // Seção de Resumo da IA (caso haja)
    if (summary) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: 'SÍNTESE EXECUTIVA DO ATENDIMENTO (IA)',
              bold: true,
              size: 22,
              color: '1E3A8A',
              font: 'Segoe UI'
            })
          ],
          spacing: { before: 120, after: 100 }
        }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  borders: {
                    left: { style: BorderStyle.SINGLE, size: 16, color: '3B82F6' },
                    top: { style: BorderStyle.NONE },
                    bottom: { style: BorderStyle.NONE },
                    right: { style: BorderStyle.NONE }
                  },
                  shading: { fill: 'EFF6FF', type: ShadingType.CLEAR },
                  margins: { top: 120, bottom: 120, left: 160, right: 160 },
                  children: [
                    new Paragraph({
                      children: [
                        new TextRun({
                          text: summary,
                          size: 19,
                          color: '1E293B',
                          font: 'Segoe UI'
                        })
                      ]
                    })
                  ]
                })
              ]
            })
          ]
        }),
        new Paragraph({ spacing: { after: 240 } })
      );
    }

    // Seção de Ações Realizadas
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: 'AÇÕES E PROCEDIMENTOS EXECUTADOS',
            bold: true,
            size: 22,
            color: '1E3A8A',
            font: 'Segoe UI'
          })
        ],
        spacing: { before: 120, after: 120 }
      })
    );

    const actionRows = [
      new TableRow({
        children: [
          new TableCell({
            width: { size: 10, type: WidthType.PERCENTAGE },
            shading: { fill: '2563EB', type: ShadingType.CLEAR },
            borders: metaBorders,
            margins: { top: 100, bottom: 100, left: 100, right: 100 },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({ text: 'ITEM', bold: true, size: 18, color: 'FFFFFF', font: 'Segoe UI' })
                ]
              })
            ]
          }),
          new TableCell({
            width: { size: 90, type: WidthType.PERCENTAGE },
            shading: { fill: '2563EB', type: ShadingType.CLEAR },
            borders: metaBorders,
            margins: { top: 100, bottom: 100, left: 120, right: 120 },
            children: [
              new Paragraph({
                children: [
                  new TextRun({ text: 'DESCRIÇÃO TÉCNICA DA AÇÃO', bold: true, size: 18, color: 'FFFFFF', font: 'Segoe UI' })
                ]
              })
            ]
          })
        ]
      })
    ];

    actions.forEach((act, idx) => {
      const isEven = idx % 2 === 0;
      const fill = isEven ? 'FFFFFF' : 'F8FAFC';
      actionRows.push(
        new TableRow({
          children: [
            new TableCell({
              width: { size: 10, type: WidthType.PERCENTAGE },
              shading: { fill, type: ShadingType.CLEAR },
              borders: metaBorders,
              margins: { top: 80, bottom: 80, left: 80, right: 80 },
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [
                    new TextRun({ text: String(idx + 1).padStart(2, '0'), bold: true, size: 18, color: '475569', font: 'Segoe UI' })
                  ]
                })
              ]
            }),
            new TableCell({
              width: { size: 90, type: WidthType.PERCENTAGE },
              shading: { fill, type: ShadingType.CLEAR },
              borders: metaBorders,
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              children: [
                new Paragraph({
                  children: [
                    new TextRun({ text: act.trim(), size: 19, color: '0F172A', font: 'Segoe UI' })
                  ]
                })
              ]
            })
          ]
        })
      );
    });

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: actionRows
      }),
      new Paragraph({ spacing: { after: 360 } })
    );

    // Bloco de Assinaturas
    const sigCell = (role, nameText) => new TableCell({
      width: { size: 50, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: BorderStyle.NONE },
        bottom: { style: BorderStyle.NONE },
        left: { style: BorderStyle.NONE },
        right: { style: BorderStyle.NONE }
      },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [
            new TextRun({ text: '________________________________________', size: 18, color: '94A3B8' })
          ]
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 60 },
          children: [
            new TextRun({ text: role, bold: true, size: 18, color: '1E293B', font: 'Segoe UI' })
          ]
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [
            new TextRun({ text: nameText || '—', size: 16, color: '64748B', font: 'Segoe UI' })
          ]
        })
      ]
    });

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              sigCell('Técnico de Suporte', tech),
              sigCell('Usuário / Responsável', user || station)
            ]
          })
        ]
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 300 },
        children: [
          new TextRun({
            text: 'Documento técnico de controle interno de TI — Gerado automaticamente pelo DC-TI Corporate Support Engine.',
            italics: true,
            size: 15,
            color: '94A3B8',
            font: 'Segoe UI'
          })
        ]
      })
    );

    const doc = new Document({
      sections: [{
        properties: {
          page: {
            margin: {
              top: 1000,
              bottom: 1000,
              left: 1200,
              right: 1200
            }
          }
        },
        children
      }]
    });

    const buffer = await Packer.toBuffer(doc);
    fs.writeFileSync(filePath, buffer);
  }

  async _generatePdf({ filePath, orderId, nowFormatted, station, tech, user, summary, actions }) {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 40,
        info: {
          Title: `Ordem de Serviço ${orderId}`,
          Author: tech || 'DC-TI Support',
          Subject: 'Ordem de Serviço Técnica Interna',
          CreationDate: new Date()
        }
      });

      const writeStream = fs.createWriteStream(filePath);
      doc.pipe(writeStream);

      // Paleta corporativa moderna
      const primaryColor = '#1e3a8a';
      const secondaryColor = '#2563eb';
      const textColor = '#0f172a';
      const mutedText = '#64748b';
      const lightBg = '#f8fafc';
      const borderColor = '#e2e8f0';

      const pageWidth = 595.28;
      const left = 40;
      const right = 555;
      const contentWidth = right - left;

      const drawTopAccent = () => {
        doc.rect(0, 0, pageWidth, 5).fill(primaryColor);
      };

      const drawFooter = () => {
        doc.strokeColor(borderColor).lineWidth(0.75)
          .moveTo(left, 782).lineTo(right, 782).stroke();
        doc.font('Helvetica-Oblique').fontSize(7.5).fillColor('#94a3b8')
          .text(
            'Documento técnico de controle interno de TI — Gerado automaticamente pelo DC-TI Corporate Support Engine.',
            left,
            790,
            { width: contentWidth, align: 'center' }
          );
      };

      const drawSectionTitle = (title, y) => {
        doc.roundedRect(left, y + 1, 3.5, 12, 1.5).fill(secondaryColor);
        doc.font('Helvetica-Bold').fontSize(10.5).fillColor(primaryColor)
          .text(title, left + 10, y);
        return y + 18;
      };

      drawTopAccent();

      // 1. Cabeçalho com Logo (contida em caixa segura para nunca sobrepor a linha divisória)
      const headerY = 32;
      if (this.logoPath && fs.existsSync(this.logoPath)) {
        try {
          const imgBuffer = fs.readFileSync(this.logoPath);
          doc.image(imgBuffer, left, headerY, { fit: [110, 56], valign: 'center' });
        } catch (e) {
          console.error('[ServiceOrder] Falha ao renderizar logo no PDF:', e.message);
        }
      }

      // Título e Subtítulo alinhados à direita
      const titleBoxX = left + 125;
      const titleBoxW = contentWidth - 125;

      doc.font('Helvetica-Bold')
        .fontSize(16.5)
        .fillColor(primaryColor)
        .text('ORDEM DE SERVIÇO INTERNA', titleBoxX, headerY + 4, { align: 'right', width: titleBoxW });

      doc.font('Helvetica-Bold')
        .fontSize(8.5)
        .fillColor(secondaryColor)
        .text('DEPARTAMENTO CORPORATIVO DE TI', titleBoxX, headerY + 25, { align: 'right', width: titleBoxW });

      doc.font('Helvetica')
        .fontSize(8)
        .fillColor(mutedText)
        .text(`Protocolo: ${orderId}  •  Emissão: ${nowFormatted}`, titleBoxX, headerY + 39, { align: 'right', width: titleBoxW });

      // Linha divisória horizontal bem abaixo do logo e do bloco de título
      let currentY = 102;
      doc.strokeColor(secondaryColor).lineWidth(1.5).moveTo(left, currentY).lineTo(right, currentY).stroke();
      currentY += 16;

      // 2. Cartão de Metadados / Informações do Atendimento (grid 2 colunas com altura dinâmica)
      const colGap = 16;
      const cardPadX = 14;
      const cardPadY = 10;
      const colWidth = (contentWidth - cardPadX * 2 - colGap) / 2;
      const col1X = left + cardPadX;
      const col2X = col1X + colWidth + colGap;

      const metaRows = [
        [
          { label: 'ESTAÇÃO (HOSTNAME)', value: station },
          { label: 'PROTOCOLO INTERNO', value: orderId }
        ],
        [
          { label: 'TÉCNICO RESPONSÁVEL', value: tech },
          { label: 'DATA/HORA LOCAL', value: nowFormatted }
        ]
      ];
      if (user) {
        metaRows.push([{ label: 'USUÁRIO SOLICITANTE', value: user, fullWidth: true }]);
      }

      const rowHeights = metaRows.map(row => {
        let maxH = 0;
        for (const field of row) {
          const w = field.fullWidth ? contentWidth - cardPadX * 2 : colWidth;
          const valH = doc.font('Helvetica-Bold').fontSize(9.5).heightOfString(field.value || '—', { width: w });
          maxH = Math.max(maxH, 11 + valH);
        }
        return maxH;
      });

      const rowGap = 12;
      const metaBoxHeight = cardPadY * 2 + rowHeights.reduce((a, b) => a + b, 0) + rowGap * (metaRows.length - 1);

      doc.roundedRect(left, currentY, contentWidth, metaBoxHeight, 6).fillAndStroke(lightBg, borderColor);

      let rowY = currentY + cardPadY;
      metaRows.forEach((row, rIdx) => {
        row.forEach((field, cIdx) => {
          const x = cIdx === 0 ? col1X : col2X;
          const w = field.fullWidth ? contentWidth - cardPadX * 2 : colWidth;
          doc.font('Helvetica-Bold').fontSize(7).fillColor(mutedText)
            .text(field.label, x, rowY, { width: w });
          doc.font('Helvetica-Bold').fontSize(9.5).fillColor(textColor)
            .text(field.value || '—', x, rowY + 10, { width: w });
        });

        rowY += rowHeights[rIdx];
        if (rIdx < metaRows.length - 1) {
          const dividerY = rowY + rowGap / 2;
          doc.strokeColor(borderColor).lineWidth(0.5)
            .moveTo(col1X, dividerY).lineTo(right - cardPadX, dividerY).stroke();
          rowY += rowGap;
        }
      });

      currentY += metaBoxHeight + 18;

      // 3. Síntese Executiva da IA (se houver)
      if (summary) {
        currentY = drawSectionTitle('SÍNTESE EXECUTIVA DO ATENDIMENTO (IA)', currentY);

        const summaryBoxY = currentY;
        const summaryTextY = currentY + 10;
        const textHeight = doc.font('Helvetica').fontSize(9)
          .heightOfString(summary, { width: contentWidth - 28, lineGap: 2.5 });
        const boxHeight = Math.max(textHeight + 20, 40);

        // Fundo azul suave com borda e barra lateral recortada dentro dos cantos arredondados
        doc.roundedRect(left, summaryBoxY, contentWidth, boxHeight, 6).fillAndStroke('#eff6ff', '#bfdbfe');
        doc.save();
        doc.roundedRect(left, summaryBoxY, contentWidth, boxHeight, 6).clip();
        doc.rect(left, summaryBoxY, 4, boxHeight).fill(secondaryColor);
        doc.restore();

        doc.fillColor('#1e293b').font('Helvetica').fontSize(9)
          .text(summary, left + 16, summaryTextY, { width: contentWidth - 28, lineGap: 2.5 });

        currentY = summaryBoxY + boxHeight + 20;
      }

      // 4. Ações e Procedimentos Executados
      currentY = drawSectionTitle('AÇÕES E PROCEDIMENTOS EXECUTADOS', currentY);

      const drawTableHeader = (y, isContinuation = false) => {
        const tableHeaderHeight = 24;
        doc.rect(left, y, contentWidth, tableHeaderHeight).fill(primaryColor);
        doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5);
        doc.text('ITEM', left + 10, y + 7.5, { width: 35, align: 'center' });
        doc.text(
          isContinuation ? 'DESCRIÇÃO TÉCNICA DA AÇÃO REALIZADA (CONT.)' : 'DESCRIÇÃO TÉCNICA DA AÇÃO REALIZADA',
          left + 55,
          y + 7.5,
          { width: contentWidth - 65 }
        );
        return y + tableHeaderHeight;
      };

      currentY = drawTableHeader(currentY, false);

      // Itens
      actions.forEach((act, idx) => {
        const itemNumber = String(idx + 1).padStart(2, '0');
        const text = act.trim();
        const textHeight = doc.font('Helvetica').fontSize(8.5)
          .heightOfString(text, { width: contentWidth - 72, lineGap: 2 });
        const rowHeight = Math.max(textHeight + 14, 26);

        // Quebra de página caso necessário
        if (currentY + rowHeight > 745) {
          drawFooter();
          doc.addPage();
          drawTopAccent();
          currentY = drawTableHeader(40, true);
        }

        const bg = idx % 2 === 0 ? '#ffffff' : lightBg;
        doc.rect(left, currentY, contentWidth, rowHeight).fillAndStroke(bg, borderColor);

        doc.fillColor(secondaryColor).font('Helvetica-Bold').fontSize(8.5)
          .text(itemNumber, left + 10, currentY + 7.5, { width: 35, align: 'center' });

        doc.fillColor(textColor).font('Helvetica').fontSize(8.5)
          .text(text, left + 55, currentY + 7.5, { width: contentWidth - 72, lineGap: 2 });

        currentY += rowHeight;
      });

      currentY += 34;

      // 5. Bloco de Assinaturas (verifica espaço na página)
      if (currentY + 70 > 765) {
        drawFooter();
        doc.addPage();
        drawTopAccent();
        currentY = 54;
      }

      const sigWidth = 205;
      const sig1X = left + 20;
      const sig2X = right - sigWidth - 20;

      // Linhas de assinatura
      doc.strokeColor('#cbd5e1').lineWidth(1)
        .moveTo(sig1X, currentY).lineTo(sig1X + sigWidth, currentY).stroke()
        .moveTo(sig2X, currentY).lineTo(sig2X + sigWidth, currentY).stroke();

      currentY += 8;
      doc.font('Helvetica-Bold').fontSize(9).fillColor(textColor)
        .text('Técnico de Suporte', sig1X, currentY, { width: sigWidth, align: 'center' })
        .text('Usuário / Responsável', sig2X, currentY, { width: sigWidth, align: 'center' });

      currentY += 13;
      doc.font('Helvetica').fontSize(8).fillColor(mutedText)
        .text(tech, sig1X, currentY, { width: sigWidth, align: 'center' })
        .text(user || station, sig2X, currentY, { width: sigWidth, align: 'center' });

      drawFooter();

      doc.end();

      writeStream.on('finish', () => resolve(filePath));
      writeStream.on('error', (err) => reject(err));
    });
  }
}

module.exports = { ServiceOrderService };
