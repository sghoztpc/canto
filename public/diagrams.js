// Draws ```mermaid blocks (flowcharts, sequence, class, state, ER, Gantt, timeline, mind map,
// pie, journey, git graph, quadrant, Sankey, XY charts, block, architecture...).
// Mermaid (public/vendor/mermaid.min.js, 11.4.1) is loaded the first time a diagram appears.
// It runs with securityLevel "strict": no clicks, scripts or raw HTML from a model's diagram.
// Drawings are kept by their source, so a reply that repaints while streaming doesn't redraw.

const drawn = new Map(); // source -> svg, or an Error
let loading = null;
let count = 0;

function load() {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/mermaid.min.js';
    script.onload = () => {
      window.mermaid.initialize({
        // Canto's wallpapers are all dark. The colours match the charts (public/charts.js).
        startOnLoad: false, securityLevel: 'strict', theme: 'base',
        themeVariables: {
          darkMode: true, background: 'transparent', fontSize: '14px',
          primaryColor: '#1e3350', primaryTextColor: '#e8eef6', primaryBorderColor: '#6ea8fe',
          secondaryColor: '#3a2e17', secondaryTextColor: '#f6ead2', secondaryBorderColor: '#f2b45a',
          tertiaryColor: '#1d3324', tertiaryTextColor: '#dff3e4', tertiaryBorderColor: '#7bd88f',
          lineColor: '#9fb3c8', textColor: '#e8eef6', mainBkg: '#1e3350', nodeBorder: '#6ea8fe',
          edgeLabelBackground: '#1b2230', clusterBkg: '#ffffff0d', clusterBorder: '#9fb3c855',
          actorBkg: '#1e3350', actorBorder: '#6ea8fe', actorTextColor: '#e8eef6', signalColor: '#c9d6e3', signalTextColor: '#e8eef6',
          noteBkgColor: '#3a2e17', noteTextColor: '#f6ead2', noteBorderColor: '#f2b45a',
          sectionBkgColor: '#1e3350', altSectionBkgColor: '#ffffff08', taskBkgColor: '#6ea8fe', taskTextColor: '#0d1520',
          taskTextOutsideColor: '#e8eef6', taskBorderColor: '#6ea8fe', activeTaskBkgColor: '#f2b45a', doneTaskBkgColor: '#7bd88f',
          gridColor: '#9fb3c833', todayLineColor: '#f27a8a',
          cScale0: '#6ea8fe', cScale1: '#f2b45a', cScale2: '#7bd88f', cScale3: '#f27a8a', cScale4: '#b89cf7', cScale5: '#4fd1c5', cScale6: '#e88c4f', cScale7: '#a3b1c2',
          pie1: '#6ea8fe', pie2: '#f2b45a', pie3: '#7bd88f', pie4: '#f27a8a', pie5: '#b89cf7', pie6: '#4fd1c5', pie7: '#e88c4f', pie8: '#a3b1c2',
        },
        fontFamily: getComputedStyle(document.body).fontFamily, flowchart: { htmlLabels: false },
      });
      resolve(window.mermaid);
    };
    script.onerror = () => reject(new Error('Could not load the diagram library.'));
    document.head.append(script);
  });
  return loading;
}

async function draw(node) {
  node.dataset.done = '1';
  const source = node.dataset.src;
  if (!drawn.has(source)) {
    try {
      const mermaid = await load();
      const { svg } = await mermaid.render(`canto-diagram-${++count}`, source);
      drawn.set(source, svg);
    } catch (err) {
      drawn.set(source, err instanceof Error ? err : new Error(String(err)));
    }
  }
  const result = drawn.get(source);
  if (!node.isConnected) return;
  if (result instanceof Error) {
    // The code stays, with a short note, so a broken diagram is still readable.
    node.classList.add('md-mermaid-error');
    node.append(Object.assign(document.createElement('div'), { className: 'md-mermaid-note', textContent: `This diagram could not be drawn: ${result.message.split('\n')[0].slice(0, 160)}` }));
    return;
  }
  node.innerHTML = result; // Mermaid's own output, made in strict mode.
  node.classList.add('drawn');
}

function scan(root = document) {
  for (const node of root.querySelectorAll('.md-mermaid:not([data-done])')) draw(node);
}

new MutationObserver(() => scan()).observe(document.body, { childList: true, subtree: true });
scan();
