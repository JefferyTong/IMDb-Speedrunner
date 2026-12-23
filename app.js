(() => {
  'use strict';

  const PROXY_BASE = '/api/tmdb';
  const IMAGE_BASE = 'https://image.tmdb.org/t/p/w185';
  const TITLE_LIMIT = 6;
  const COLLAB_LIMIT = 20;
  const CONCURRENCY = 4;
  const MAX_RENDERED_PATHS = 45;
  const SEARCH_BUDGET = 40;

  const $ = (id) => document.getElementById(id);
  const state = {
    token: 'server',
    suggestionTimers: { start: null, end: null },
    selected: { start: null, end: null },
    personSearchSeq: { start: 0, end: 0 },
    abortController: null,
    requestCount: 0,
    titleCount: 0,
    expandedCount: 0,
    result: null,
    graph: { width: 1000, height: 380, scale: 1, tx: 0, ty: 0, dragging: false, lastX: 0, lastY: 0 },
    caches: null
  };

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const imageUrl = (path) => path ? `${IMAGE_BASE}${path}` : '';
  const profileUrl = (id) => `https://www.themoviedb.org/person/${encodeURIComponent(id)}`;

  function setApiStatus() {
    $('findPath').disabled = !(state.selected.start && state.selected.end);
  }

  function setMessage(id, text, kind = '') {
    const el = $(id);
    el.textContent = text || '';
    el.style.color = kind === 'error' ? '#9a4e3c' : kind === 'success' ? '#2e7650' : '';
  }

  async function api(path, params = {}, signal = undefined) {
    const url = new URL(PROXY_BASE, window.location.origin);
    url.searchParams.set('path', path);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    state.requestCount += 1;
    updateProgress();
    const response = await fetch(url, { headers: { accept: 'application/json' }, signal });
    if (!response.ok) {
      if (response.status === 429) throw new Error('Too many searches at once. Please wait a moment and try again.');
      throw new Error('Search is temporarily unavailable. Please try again in a moment.');
    }
    return response.json();
  }

  async function mapLimit(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    });
    await Promise.all(runners);
    return results;
  }

  function resetProgress() {
    state.requestCount = 0;
    state.titleCount = 0;
    state.expandedCount = 0;
    $('progressNumber').textContent = '0%';
    $('progressBar').style.width = '0%';
  }

  function updateProgress(detail) {
    const bar = $('progressBar');
    const number = $('progressNumber');
    const detailText = $('progressDetail');
    const pct = Math.min(94, Math.round(state.expandedCount / SEARCH_BUDGET * 100));
    if (number) number.textContent = `${pct}%`;
    if (bar) bar.style.width = `${pct}%`;
    if (detail && detailText) detailText.textContent = detail;
  }

  function renderPersonChoice(which, person) {
    const slot = $(`${which}Choice`);
    if (!person) {
      slot.innerHTML = '';
      return;
    }
    const department = person.known_for_department || 'Person';
    const img = imageUrl(person.profile_path);
    slot.innerHTML = `<div class="selected-person">${img ? `<img src="${escapeHtml(img)}" alt="" />` : '<span class="input-symbol">●</span>'}<span><strong>${escapeHtml(person.name)}</strong><small>${escapeHtml(department)}</small></span></div>`;
  }

  function selectPerson(which, person) {
    state.selected[which] = person;
    renderPersonChoice(which, person);
    $(`${which}Suggestions`).hidden = true;
    const input = $(`${which}Query`);
    input.value = person.name;
    setApiStatus();
    setMessage('searchMessage', '');
  }

  async function searchPerson(which) {
    const query = $(`${which}Query`).value.trim();
    if (!query) {
      setMessage('searchMessage', 'Enter a person’s name first.', 'error');
      return;
    }
    const seq = ++state.personSearchSeq[which];
    const list = $(`${which}Suggestions`);
    list.hidden = false;
    list.innerHTML = '<div class="suggestion"><div><strong>Searching people…</strong><small>Looking up people</small></div></div>';
    try {
      const data = await api('/search/person', { query, include_adult: 'false', language: 'en-US', page: 1 });
      if (seq !== state.personSearchSeq[which]) return;
      const results = (data.results || []).slice(0, 7);
      list.innerHTML = '';
      if (!results.length) {
        list.innerHTML = '<div class="suggestion"><div><strong>No matches found</strong><small>Try a different spelling or full name.</small></div></div>';
        return;
      }
      results.forEach((person) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'suggestion';
        const img = document.createElement(person.profile_path ? 'img' : 'span');
        if (person.profile_path) {
          img.src = imageUrl(person.profile_path);
          img.alt = '';
        } else {
          img.className = 'input-symbol';
          img.textContent = '●';
        }
        const meta = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = person.name;
        const known = document.createElement('small');
        const knownFor = (person.known_for || []).map((credit) => credit.title || credit.name).filter(Boolean).slice(0, 2).join(', ');
        known.textContent = `${person.known_for_department || 'Person'}${knownFor ? ` · ${knownFor}` : ''}`;
        meta.append(name, known);
        button.append(img, meta);
        button.addEventListener('click', () => selectPerson(which, person));
        list.append(button);
      });
    } catch (error) {
      if (seq !== state.personSearchSeq[which]) return;
      list.innerHTML = `<div class="suggestion"><div><strong>Search failed</strong><small>${escapeHtml(error.message)}</small></div></div>`;
    }
  }

  function titleDisplay(credit) {
    return credit.title || credit.name || credit.original_title || credit.original_name || 'Untitled';
  }

  function creditYear(credit) {
    const date = credit.release_date || credit.first_air_date || '';
    return date ? date.slice(0, 4) : '';
  }

  function titleScore(credit) {
    return Math.log1p(Number(credit.popularity) || 0) * 2 + Math.log1p(Number(credit.vote_count) || 0);
  }

  function collaborationScore(person) {
    return Number(person.popularity) || 0;
  }

  async function getPersonCredits(personId, signal) {
    if (state.caches.personCredits.has(personId)) return state.caches.personCredits.get(personId);
    const promise = api(`/person/${personId}/combined_credits`, { language: 'en-US' }, signal);
    state.caches.personCredits.set(personId, promise);
    try { return await promise; }
    catch (error) { state.caches.personCredits.delete(personId); throw error; }
  }

  async function getTitleCredits(mediaType, titleId, signal) {
    const cacheKey = `${mediaType}:${titleId}`;
    if (state.caches.titleCredits.has(cacheKey)) return state.caches.titleCredits.get(cacheKey);
    const endpoint = mediaType === 'tv' ? `/tv/${titleId}/credits` : `/movie/${titleId}/credits`;
    const promise = api(endpoint, { language: 'en-US' }, signal);
    state.caches.titleCredits.set(cacheKey, promise);
    try { return await promise; }
    catch (error) { state.caches.titleCredits.delete(cacheKey); throw error; }
  }

  function addPersonNode(graph, person) {
    if (!person || person.id == null) return;
    const id = String(person.id);
    const previous = graph.nodes.get(id);
    const next = {
      id,
      name: person.name || previous?.name || 'Unknown person',
      popularity: Math.max(Number(person.popularity) || 0, previous?.popularity || 0),
      profile_path: person.profile_path || previous?.profile_path || null,
      known_for_department: person.known_for_department || previous?.known_for_department || 'Person'
    };
    graph.nodes.set(id, next);
  }

  function addCollaboration(graph, fromId, collaborator, title) {
    const toId = String(collaborator.id);
    if (!toId || toId === String(fromId)) return;
    addPersonNode(graph, collaborator);
    const key = [String(fromId), toId].sort((a, b) => a.localeCompare(b)).join('|');
    let edge = graph.edges.get(key);
    if (!edge) {
      edge = { key, a: String(fromId), b: toId, titles: [] };
      graph.edges.set(key, edge);
    }
    const titleKey = `${title.media_type}:${title.id}`;
    if (!edge.titles.some((item) => item.key === titleKey)) edge.titles.push({ ...title, key: titleKey });
  }

  function collaboratorsFromCredits(credits) {
    const cast = (credits.cast || []).slice().sort((a, b) => collaborationScore(b) - collaborationScore(a)).slice(0, COLLAB_LIMIT);
    const coreJobs = new Set(['Director', 'Co-Director', 'Writer', 'Screenplay', 'Story', 'Producer', 'Executive Producer', 'Creator']);
    const keyCrew = (credits.crew || []).filter((person) => coreJobs.has(person.job) || ['Directing', 'Writing'].includes(person.department));
    keyCrew.sort((a, b) => collaborationScore(b) - collaborationScore(a));
    const combined = [...cast, ...keyCrew.slice(0, 8)];
    const unique = new Map();
    combined.forEach((person) => {
      const id = String(person.id);
      const old = unique.get(id);
      if (!old || collaborationScore(person) > collaborationScore(old)) unique.set(id, person);
    });
    return Array.from(unique.values()).sort((a, b) => collaborationScore(b) - collaborationScore(a)).slice(0, COLLAB_LIMIT + 8);
  }

  async function expandPerson(personId, signal) {
    const personCredits = await getPersonCredits(personId, signal);
    const allCredits = [...(personCredits.cast || []), ...(personCredits.crew || [])]
      .filter((credit) => (credit.media_type === 'movie' || credit.media_type === 'tv') && credit.id != null);
    const uniqueTitles = new Map();
    allCredits.forEach((credit) => {
      const key = `${credit.media_type}:${credit.id}`;
      const existing = uniqueTitles.get(key);
      if (!existing || titleScore(credit) > titleScore(existing)) uniqueTitles.set(key, credit);
    });
    const selectedTitles = Array.from(uniqueTitles.values()).sort((a, b) => titleScore(b) - titleScore(a)).slice(0, TITLE_LIMIT);
    const titleData = selectedTitles.map((credit) => ({
      id: credit.id,
      media_type: credit.media_type,
      title: titleDisplay(credit),
      year: creditYear(credit),
      popularity: Number(credit.popularity) || 0,
      vote_count: Number(credit.vote_count) || 0
    }));
    state.titleCount += selectedTitles.length;
    updateProgress(`Checking ${selectedTitles.length} selected film and TV credits for this person…`);
    const titleResults = await mapLimit(selectedTitles, 3, async (credit, index) => {
      const metadata = titleData[index];
      try {
        const titleCredits = await getTitleCredits(credit.media_type, credit.id, signal);
        return { title: metadata, people: collaboratorsFromCredits(titleCredits) };
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        return { title: metadata, people: [], error: error.message };
      }
    });
    const edges = [];
    titleResults.forEach((result) => {
      result.people.forEach((person) => edges.push({ collaborator: person, title: result.title }));
    });
    return edges;
  }

  function computeMeetingDistance(distA, distB) {
    let best = Infinity;
    for (const [id, distanceA] of distA.entries()) {
      if (distB.has(id)) best = Math.min(best, distanceA + distB.get(id));
    }
    return best;
  }

  async function exploreNetwork(start, end, maxExpanded, signal) {
    const graph = { nodes: new Map(), edges: new Map() };
    addPersonNode(graph, start);
    addPersonNode(graph, end);
    const startId = String(start.id);
    const endId = String(end.id);
    const sides = {
      A: { dist: new Map([[startId, 0]]), frontier: [startId], expandedDepth: 0 },
      B: { dist: new Map([[endId, 0]]), frontier: [endId], expandedDepth: 0 }
    };
    let bestMeeting = Infinity;
    let expandedAfterMeet = 0;
    const extraAfterMeet = Math.min(5, Math.max(2, Math.floor(maxExpanded * 0.12)));
    const maxDepthPerSide = 4;
    while (state.expandedCount < maxExpanded) {
      if (signal.aborted) throw new DOMException('Search cancelled', 'AbortError');
      const available = ['A', 'B'].filter((key) => sides[key].frontier.length && sides[key].expandedDepth < maxDepthPerSide);
      if (!available.length) break;
      const sideKey = available.length === 1 ? available[0] : (sides[available[0]].frontier.length <= sides[available[1]].frontier.length ? available[0] : available[1]);
      const side = sides[sideKey];
      const frontier = side.frontier;
      side.frontier = [];
      const remaining = maxExpanded - state.expandedCount;
      const currentLayer = frontier.slice(0, remaining);
      if (!currentLayer.length) break;
      const nextFrontier = [];
      await mapLimit(currentLayer, CONCURRENCY, async (personId) => {
        const person = graph.nodes.get(personId);
        updateProgress(`Expanding ${person?.name || 'a person'}’s shared-credit network…`);
        const collaborations = await expandPerson(personId, signal);
        state.expandedCount += 1;
        collaborations.forEach(({ collaborator, title }) => {
          addCollaboration(graph, personId, collaborator, title);
          const collaboratorId = String(collaborator.id);
          if (!side.dist.has(collaboratorId)) {
            side.dist.set(collaboratorId, (side.dist.get(personId) ?? side.expandedDepth) + 1);
            nextFrontier.push(collaboratorId);
          }
        });
        updateProgress();
      });
      side.frontier = nextFrontier;
      side.expandedDepth += 1;
      const currentBest = computeMeetingDistance(sides.A.dist, sides.B.dist);
      if (currentBest < bestMeeting) {
        bestMeeting = currentBest;
        expandedAfterMeet = 0;
      } else if (bestMeeting < Infinity) {
        expandedAfterMeet += currentLayer.length;
      }
      if (bestMeeting < Infinity && expandedAfterMeet >= extraAfterMeet) break;
    }
    return { graph, startId, endId, bestMeeting };
  }

  function adjacencyFromGraph(graph) {
    const adjacency = new Map();
    graph.nodes.forEach((_, id) => adjacency.set(id, []));
    graph.edges.forEach((edge) => {
      if (!adjacency.has(edge.a)) adjacency.set(edge.a, []);
      if (!adjacency.has(edge.b)) adjacency.set(edge.b, []);
      adjacency.get(edge.a).push({ id: edge.b, edge });
      adjacency.get(edge.b).push({ id: edge.a, edge });
    });
    return adjacency;
  }

  function bfsDistances(adjacency, startId) {
    const distances = new Map([[startId, 0]]);
    const queue = [startId];
    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index];
      for (const neighbor of adjacency.get(current) || []) {
        if (!distances.has(neighbor.id)) {
          distances.set(neighbor.id, distances.get(current) + 1);
          queue.push(neighbor.id);
        }
      }
    }
    return distances;
  }

  function topCredit(edge) {
    return edge.titles.slice().sort((a, b) => titleScore(b) - titleScore(a))[0] || { title: 'Shared screen credit', year: '' };
  }

  function collectShortestPaths(graph, startId, endId) {
    const adjacency = adjacencyFromGraph(graph);
    const fromStart = bfsDistances(adjacency, startId);
    if (!fromStart.has(endId)) return { distance: Infinity, count: 0, routes: [], adjacency };
    const fromEnd = bfsDistances(adjacency, endId);
    const distance = fromStart.get(endId);
    const ordered = Array.from(fromStart.entries()).filter(([, d]) => d <= distance).sort((a, b) => a[1] - b[1]);
    const ways = new Map([[startId, 1]]);
    ordered.forEach(([id, d]) => {
      const count = ways.get(id) || 0;
      if (!count) return;
      for (const neighbor of adjacency.get(id) || []) {
        if (fromStart.get(neighbor.id) === d + 1 && fromStart.get(neighbor.id) + (fromEnd.get(neighbor.id) ?? Infinity) === distance) {
          ways.set(neighbor.id, Math.min(1000000000, (ways.get(neighbor.id) || 0) + count));
        }
      }
    });
    const totalCount = ways.get(endId) || 0;
    const routes = [];
    const ids = [startId];
    const legs = [];
    function walk(current) {
      if (routes.length >= MAX_RENDERED_PATHS) return;
      if (current === endId) {
        const people = ids.map((id) => graph.nodes.get(id)).filter(Boolean);
        const connectors = people.slice(1, -1);
        const popularity = connectors.map((person) => Math.max(0, Number(person.popularity) || 0));
        const popularityScore = popularity.length ? popularity.reduce((sum, value) => sum + Math.log1p(value), 0) / popularity.length : 0;
        routes.push({ people, legs: legs.slice(), popularityScore });
        return;
      }
      const currentDistance = fromStart.get(current);
      const candidates = (adjacency.get(current) || []).filter((neighbor) =>
        fromStart.get(neighbor.id) === currentDistance + 1 &&
        fromStart.get(neighbor.id) + (fromEnd.get(neighbor.id) ?? Infinity) === distance
      );
      candidates.sort((a, b) => (graph.nodes.get(b.id)?.popularity || 0) - (graph.nodes.get(a.id)?.popularity || 0));
      for (const candidate of candidates) {
        ids.push(candidate.id);
        legs.push(topCredit(candidate.edge));
        walk(candidate.id);
        legs.pop();
        ids.pop();
        if (routes.length >= MAX_RENDERED_PATHS) break;
      }
    }
    walk(startId);
    routes.sort((a, b) => b.popularityScore - a.popularityScore);
    return { distance, count: totalCount, routes, adjacency };
  }

  function renderRouteChain(route) {
    if (!route) return '<div class="empty-routes">No route to display.</div>';
    return `<div class="route-chain">${route.people.map((person, index) => {
      const role = index === 0 ? 'START' : index === route.people.length - 1 ? 'DESTINATION' : `CONNECTOR ${index}`;
      const img = person.profile_path
        ? `<img class="route-avatar" src="${escapeHtml(imageUrl(person.profile_path))}" alt="Portrait of ${escapeHtml(person.name)}" loading="lazy" />`
        : `<span class="route-avatar route-avatar-fallback" aria-hidden="true">${escapeHtml(person.name.split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase())}</span>`;
      const personCard = `<div class="route-person-card"><a class="route-person-link" href="${profileUrl(person.id)}" target="_blank" rel="noreferrer">${img}<span class="route-person-copy"><strong>${escapeHtml(person.name)}</strong><small>${role}${person.known_for_department ? ` · ${escapeHtml(person.known_for_department)}` : ''}</small></span></a></div>`;
      const credit = index < route.legs.length ? route.legs[index] : null;
      const connector = credit ? `<div class="route-connection"><span class="route-connection-line" aria-hidden="true"></span><span class="route-connection-card"><span class="route-connection-label">SHARED CREDIT</span><strong>${escapeHtml(credit.title)}</strong>${credit.year ? `<small>${escapeHtml(credit.year)}</small>` : ''}</span><span class="route-connection-line" aria-hidden="true"></span></div>` : '';
      return personCard + connector;
    }).join('')}</div>`;
  }

  function stableUnit(value) {
    let hash = 2166136261;
    const text = String(value);
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) / 4294967295;
  }

  function stageColor(depth, isEnd = false) {
    if (isEnd) return '#d9363e';
    if (depth <= 0) return '#2784c7';
    if (depth === 1) return '#f28a16';
    return '#27a344';
  }

  function layoutNetwork(nodes, links, width, height, startNodeId, endNodeId, maxDepth) {
    const centerY = height / 2;
    const areaScale = Math.sqrt((width * height) / Math.max(1, nodes.length));
    const ideal = Math.max(48, Math.min(105, areaScale));
    const nodeById = new Map(nodes.map((node) => [node.id, node]));

    nodes.forEach((node) => {
      const depthFraction = Math.max(0, Math.min(1, node.stage / Math.max(1, maxDepth)));
      node.targetX = 118 + depthFraction * (width - 236);
      node.x = node.targetX + (stableUnit(`${node.id}:x`) - 0.5) * 190;
      node.y = 105 + stableUnit(`${node.id}:y`) * (height - 210);
      node.vx = 0;
      node.vy = 0;
      node.fixed = node.id === startNodeId || node.id === endNodeId;
    });

    const source = nodeById.get(startNodeId);
    const target = nodeById.get(endNodeId);
    if (source) { source.x = 115; source.y = centerY; }
    if (target) { target.x = width - 115; target.y = centerY; }

    const iterations = 95;
    let temperature = 25;
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      const dx = new Array(nodes.length).fill(0);
      const dy = new Array(nodes.length).fill(0);

      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          let vx = nodes[i].x - nodes[j].x;
          let vy = nodes[i].y - nodes[j].y;
          let distance = Math.hypot(vx, vy);
          if (distance < 0.1) {
            vx = (stableUnit(`${nodes[i].id}:${nodes[j].id}`) - 0.5) * 2;
            vy = (stableUnit(`${nodes[j].id}:${nodes[i].id}`) - 0.5) * 2;
            distance = Math.max(1, Math.hypot(vx, vy));
          }
          const force = (ideal * ideal) / distance;
          const fx = (vx / distance) * force;
          const fy = (vy / distance) * force;
          dx[i] += fx; dy[i] += fy;
          dx[j] -= fx; dy[j] -= fy;
        }
      }

      links.forEach((link) => {
        const a = nodeById.get(link.source);
        const b = nodeById.get(link.target);
        if (!a || !b) return;
        const ai = nodes.indexOf(a);
        const bi = nodes.indexOf(b);
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const distance = Math.max(1, Math.hypot(vx, vy));
        const force = (distance * distance / ideal) * 0.11;
        const fx = (vx / distance) * force;
        const fy = (vy / distance) * force;
        dx[ai] += fx; dy[ai] += fy;
        dx[bi] -= fx; dy[bi] -= fy;
      });

      nodes.forEach((node, index) => {
        if (node.fixed) return;
        dx[index] += (node.targetX - node.x) * 0.018;
        dy[index] += (centerY - node.y) * 0.0015;
        const magnitude = Math.hypot(dx[index], dy[index]) || 1;
        const step = Math.min(temperature, magnitude);
        node.x += (dx[index] / magnitude) * step;
        node.y += (dy[index] / magnitude) * step;
        node.x = Math.max(72, Math.min(width - 72, node.x));
        node.y = Math.max(58, Math.min(height - 58, node.y));
      });

      if (source) { source.x = 115; source.y = centerY; }
      if (target) { target.x = width - 115; target.y = centerY; }
      temperature *= 0.955;
    }
  }

  function applyGraphTransform() {
    const group = $('graphTransform');
    if (!group) return;
    group.setAttribute(
      'transform',
      `translate(${state.graph.tx} ${state.graph.ty}) scale(${state.graph.scale})`
    );
  }

  function renderGraph(routes, exploredGraph, startId, endId, distance) {
    const svg = $('connectionGraph');
    const adjacency = adjacencyFromGraph(exploredGraph);
    const fromStart = bfsDistances(adjacency, startId);
    const fromEnd = bfsDistances(adjacency, endId);

    const isShortestPerson = (id) => {
      const startDistance = fromStart.get(String(id));
      const endDistance = fromEnd.get(String(id));
      return startDistance !== undefined && endDistance !== undefined &&
        startDistance + endDistance === distance;
    };

    const makeEdgeKey = (a, b) =>
      [String(a), String(b)].sort((x, y) => x.localeCompare(y)).join('|');

    const isShortestEdge = (edge) => {
      const a = String(edge.a);
      const b = String(edge.b);
      const aStart = fromStart.get(a);
      const bStart = fromStart.get(b);
      const aEnd = fromEnd.get(a);
      const bEnd = fromEnd.get(b);

      return (aStart !== undefined && bEnd !== undefined && aStart + 1 + bEnd === distance) ||
        (bStart !== undefined && aEnd !== undefined && bStart + 1 + aEnd === distance);
    };

    // Keep complete shortest routes only. No other explored collaborators are added.
    const selectedPeople = new Map();
    const selectedEdges = new Map();
    const displayedRoutes = [];
    const maxPeople = 72;
    const maxEdges = 105;

    routes.slice(0, MAX_RENDERED_PATHS).forEach((route) => {
      const routePeople = route.people || [];
      if (routePeople.length !== distance + 1 ||
          !routePeople.every((person) => isShortestPerson(person.id))) return;

      const routeEdges = [];
      let validRoute = true;
      for (let index = 0; index < routePeople.length - 1; index += 1) {
        const key = makeEdgeKey(routePeople[index].id, routePeople[index + 1].id);
        const edge = exploredGraph.edges.get(key);
        if (!edge || !isShortestEdge(edge)) {
          validRoute = false;
          break;
        }
        routeEdges.push(edge);
      }
      if (!validRoute) return;

      const addedPeople = routePeople.filter((person) => !selectedPeople.has(String(person.id)));
      const addedEdges = routeEdges.filter((edge) => !selectedEdges.has(edge.key));
      // Avoid truncating an individual route when the graph reaches its size limit.
      if (selectedPeople.size + addedPeople.length > maxPeople ||
          selectedEdges.size + addedEdges.length > maxEdges) return;

      displayedRoutes.push(route);
      routePeople.forEach((person) => selectedPeople.set(String(person.id), person));
      routeEdges.forEach((edge) => selectedEdges.set(edge.key, edge));
    });

    if (!displayedRoutes.length) {
      svg.innerHTML = '';
      return;
    }

    const people = Array.from(selectedPeople.values());
    const edges = Array.from(selectedEdges.values());
    const nodes = [];
    const links = [];
    const personNodeId = (id) => `person:${id}`;
    const maxStage = Math.max(2, distance || 2);

    people.sort((a, b) => {
      const depthDiff = (fromStart.get(String(a.id)) || 0) - (fromStart.get(String(b.id)) || 0);
      if (depthDiff) return depthDiff;
      return (Number(b.popularity) || 0) - (Number(a.popularity) || 0);
    });

    people.forEach((person) => {
      const id = String(person.id);
      nodes.push({
        id: personNodeId(id),
        kind: 'person',
        person,
        stage: fromStart.get(id),
        isStart: id === String(startId),
        isEnd: id === String(endId),
        label: person.name || 'Unknown person'
      });
    });

    // Connect people directly. The shared movie or TV title is drawn as a label
    // at the midpoint of this line instead of as its own graph node.
    edges.forEach((edge) => {
      const aId = String(edge.a);
      const bId = String(edge.b);
      const aDepth = fromStart.get(aId);
      const bDepth = fromStart.get(bId);
      const forward = aDepth < bDepth;
      links.push({
        source: personNodeId(forward ? aId : bId),
        target: personNodeId(forward ? bId : aId),
        credit: topCredit(edge),
        route: true
      });
    });

    const width = 1440;
    const height = Math.max(820, 610 + Math.sqrt(nodes.length) * 28);
    state.graph.width = width;
    state.graph.height = height;
    state.graph.scale = 1;
    state.graph.tx = 0;
    state.graph.ty = 0;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.innerHTML = '';

    const ns = 'http://www.w3.org/2000/svg';
    const defs = document.createElementNS(ns, 'defs');
    const marker = document.createElementNS(ns, 'marker');
    marker.setAttribute('id', 'map-arrowhead');
    marker.setAttribute('viewBox', '0 0 10 10');
    marker.setAttribute('refX', '8');
    marker.setAttribute('refY', '5');
    marker.setAttribute('markerWidth', '6');
    marker.setAttribute('markerHeight', '6');
    marker.setAttribute('orient', 'auto');
    const arrow = document.createElementNS(ns, 'path');
    arrow.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
    arrow.setAttribute('fill', '#43596b');
    marker.append(arrow);
    defs.append(marker);
    svg.append(defs);

    layoutNetwork(nodes, links, width, height, personNodeId(startId), personNodeId(endId), maxStage);

    const group = document.createElementNS(ns, 'g');
    group.setAttribute('id', 'graphTransform');
    svg.append(group);
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));

    links.forEach((link) => {
      const a = nodeMap.get(link.source);
      const b = nodeMap.get(link.target);
      if (!a || !b) return;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.max(1, Math.hypot(dx, dy));
      const personPadding = 38;
      const x1 = a.x + dx / length * personPadding;
      const y1 = a.y + dy / length * personPadding;
      const x2 = b.x - dx / length * personPadding;
      const y2 = b.y - dy / length * personPadding;

      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', `M ${x1} ${y1} L ${x2} ${y2}`);
      path.setAttribute('class', 'edge-path route-edge');
      path.setAttribute('stroke', stageColor(b.stage, b.isEnd));
      path.setAttribute('marker-end', 'url(#map-arrowhead)');
      const fullTitle = `${link.credit.title || 'Shared credit'}${link.credit.year ? ` (${link.credit.year})` : ''}`;
      const tip = document.createElementNS(ns, 'title');
      tip.textContent = `${a.label} — ${fullTitle} — ${b.label}`;
      path.append(tip);
      group.append(path);

      // Place the film/TV title directly on the connection line. A white text
      // halo keeps it readable without adding a separate title node or legend.
      const label = document.createElementNS(ns, 'text');
      const title = link.credit.title || 'Shared credit';
      label.setAttribute('class', 'edge-credit-label');
      label.setAttribute('x', String((x1 + x2) / 2));
      label.setAttribute('y', String((y1 + y2) / 2));
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('dominant-baseline', 'middle');
      label.setAttribute('font-family', 'inherit');
      label.setAttribute('font-size', '13');
      label.setAttribute('font-weight', '650');
      label.setAttribute('fill', '#263746');
      label.setAttribute('stroke', '#ffffff');
      label.setAttribute('stroke-width', '6');
      label.setAttribute('stroke-linejoin', 'round');
      label.setAttribute('paint-order', 'stroke');
      label.setAttribute('pointer-events', 'none');
      label.textContent = title.length > 34 ? `${title.slice(0, 32)}…` : title;
      const labelTip = document.createElementNS(ns, 'title');
      labelTip.textContent = fullTitle;
      label.append(labelTip);
      group.append(label);
    });

    nodes.forEach((item) => {
      const color = stageColor(item.stage, item.isEnd);
      const node = document.createElementNS(ns, 'g');
      node.setAttribute(
        'class',
        `graph-node graph-person${item.isStart ? ' start-end' : ''}${item.isEnd ? ' start-end graph-destination' : ''}`
      );
      node.setAttribute('transform', `translate(${item.x} ${item.y})`);
      node.setAttribute('tabindex', '0');
      node.setAttribute('role', 'link');
      node.setAttribute('aria-label', `Open person profile for ${item.person.name}`);

      const tip = document.createElementNS(ns, 'title');
      tip.textContent = `${item.person.name} — ${item.isStart ? 'Start' : item.isEnd ? 'Destination' : `${item.stage} degrees from start`}`;
      node.append(tip);

      const ring = document.createElementNS(ns, 'circle');
      ring.setAttribute('class', 'node-ring');
      ring.setAttribute('r', '33');
      ring.setAttribute('stroke', color);
      node.append(ring);

      if (item.person.profile_path) {
        const clipId = `person-clip-${String(item.person.id).replace(/[^a-zA-Z0-9_-]/g, '')}`;
        const clip = document.createElementNS(ns, 'clipPath');
        clip.setAttribute('id', clipId);
        clip.setAttribute('clipPathUnits', 'userSpaceOnUse');
        const clipCircle = document.createElementNS(ns, 'circle');
        clipCircle.setAttribute('r', '28');
        clip.append(clipCircle);
        defs.append(clip);

        const portrait = document.createElementNS(ns, 'image');
        portrait.setAttribute('class', 'node-photo');
        portrait.setAttribute('href', imageUrl(item.person.profile_path));
        portrait.setAttribute('x', '-28');
        portrait.setAttribute('y', '-28');
        portrait.setAttribute('width', '56');
        portrait.setAttribute('height', '56');
        portrait.setAttribute('preserveAspectRatio', 'xMidYMid slice');
        portrait.setAttribute('clip-path', `url(#${clipId})`);
        node.append(portrait);
      } else {
        const initials = document.createElementNS(ns, 'text');
        initials.setAttribute('class', 'node-initials');
        initials.setAttribute('y', '5');
        initials.textContent = item.person.name
          .split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase();
        node.append(initials);
      }

      const label = document.createElementNS(ns, 'text');
      label.setAttribute('class', 'node-label');
      label.setAttribute('y', '49');
      label.textContent = item.person.name.length > 25
        ? `${item.person.name.slice(0, 23)}…`
        : item.person.name;
      node.append(label);

      const role = document.createElementNS(ns, 'text');
      role.setAttribute('class', 'node-role');
      role.setAttribute('y', '64');
      role.textContent = item.isStart ? 'START' : item.isEnd ? 'END' : `${item.stage}°`;
      node.append(role);

      node.addEventListener('click', () =>
        window.open(profileUrl(item.person.id), '_blank', 'noopener,noreferrer')
      );
      node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          window.open(profileUrl(item.person.id), '_blank', 'noopener,noreferrer');
        }
      });
      group.append(node);
    });

    applyGraphTransform();
  }

  function renderResults(result, searched, exploredGraph) {
    $('resultsSection').hidden = false;
    $('searchProgress').hidden = true;
    $('routeGraphPanel').hidden = !result.routes.length;
    $('creditFooter').hidden = false;

    if (!result.routes.length || !Number.isFinite(result.distance)) {
      $('resultSentence').textContent = `We couldn't find a connection between ${searched.start.name} and ${searched.end.name} in the credits explored.`;
      $('recognizableRouteWrap').hidden = true;
      $('methodNote').textContent = 'The search explores a sample of film and television credits, so an unexamined credit may still reveal a connection.';
      return;
    }

    const pathCount = result.count.toLocaleString();
    $('resultSentence').textContent = `We found ${pathCount} paths with ${result.distance} degrees of separation between ${searched.start.name} and ${searched.end.name}!`;

    const mostRecognizable = result.routes[0];
    $('recognizableRoute').innerHTML = renderRouteChain(mostRecognizable);
    $('recognizableRouteWrap').hidden = false;
    $('methodNote').textContent = 'The map and path count reflect the film and television credits explored; a route outside that sample may exist.';
    renderGraph(result.routes, exploredGraph, String(searched.start.id), String(searched.end.id), result.distance);
  }

  async function runSearch() {
    const start = state.selected.start;
    const end = state.selected.end;
    if (!start || !end) {
      setMessage('searchMessage', 'Search for and select both people before continuing.', 'error');
      return;
    }
    if (String(start.id) === String(end.id)) {
      setMessage('searchMessage', 'Choose two different people to find a connection.', 'error');
      return;
    }
    state.abortController?.abort();
    state.abortController = new AbortController();
    state.caches = { personCredits: new Map(), titleCredits: new Map() };
    state.result = null;
    resetProgress();
    $('resultsSection').hidden = true;
    $('searchProgress').hidden = false;
    $('progressTitle').textContent = `Connecting ${start.name} to ${end.name}`;
    $('progressDetail').textContent = 'Checking shared movie and television credits.';
    $('findPath').disabled = true;
    setMessage('searchMessage', '');
    $('searchProgress').scrollIntoView({ behavior: 'smooth', block: 'center' });
    try {
      const maxExpanded = SEARCH_BUDGET;
      const explored = await exploreNetwork(start, end, maxExpanded, state.abortController.signal);
      const found = collectShortestPaths(explored.graph, explored.startId, explored.endId);
      state.result = found;
      $('progressNumber').textContent = '100%';
      $('progressBar').style.width = '100%';
      renderResults(found, { start, end }, explored.graph);
      $('resultsSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      $('searchProgress').hidden = true;
      if (error.name === 'AbortError') {
        setMessage('searchMessage', 'Search cancelled. You can start another search.', 'error');
      } else {
        setMessage('searchMessage', error.message || 'The search failed. Please try again.', 'error');
        $('searchProgress').hidden = true;
      }
    } finally {
      $('findPath').disabled = !(state.selected.start && state.selected.end);
      state.abortController = null;
    }
  }

  function svgPointFromClient(svg, clientX, clientY) {
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const matrix = svg.getScreenCTM();
    return matrix ? point.matrixTransform(matrix.inverse()) : { x: 0, y: 0 };
  }

  function setGraphZoom(factor, clientX = null, clientY = null) {
    const svg = $('connectionGraph');
    const rect = svg.getBoundingClientRect();
    const pointX = clientX == null ? rect.left + rect.width / 2 : clientX;
    const pointY = clientY == null ? rect.top + rect.height / 2 : clientY;
    const anchor = svgPointFromClient(svg, pointX, pointY);
    const oldScale = state.graph.scale;
    const newScale = Math.max(0.45, Math.min(2.8, oldScale * factor));

    // Keep the exact SVG-space point beneath the cursor stationary during zoom.
    const worldX = (anchor.x - state.graph.tx) / oldScale;
    const worldY = (anchor.y - state.graph.ty) / oldScale;
    state.graph.scale = newScale;
    state.graph.tx = anchor.x - worldX * newScale;
    state.graph.ty = anchor.y - worldY * newScale;
    applyGraphTransform();
  }

  function setupGraphInteractions() {
    const svg = $('connectionGraph');
    svg.addEventListener('wheel', (event) => {
      event.preventDefault();
      setGraphZoom(event.deltaY < 0 ? 1.1 : 0.9, event.clientX, event.clientY);
    }, { passive: false });
    svg.addEventListener('pointerdown', (event) => {
      if (event.target.closest('.graph-person')) return;
      const point = svgPointFromClient(svg, event.clientX, event.clientY);
      state.graph.dragging = true;
      state.graph.lastX = point.x;
      state.graph.lastY = point.y;
      svg.classList.add('dragging');
      svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener('pointermove', (event) => {
      if (!state.graph.dragging) return;
      const point = svgPointFromClient(svg, event.clientX, event.clientY);
      state.graph.tx += point.x - state.graph.lastX;
      state.graph.ty += point.y - state.graph.lastY;
      state.graph.lastX = point.x;
      state.graph.lastY = point.y;
      applyGraphTransform();
    });
    const stopDrag = () => { state.graph.dragging = false; svg.classList.remove('dragging'); };
    svg.addEventListener('pointerup', stopDrag);
    svg.addEventListener('pointercancel', stopDrag);
    svg.addEventListener('lostpointercapture', stopDrag);
  }

  function attachEvents() {
    $('startQuery').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); searchPerson('start'); } });
    $('endQuery').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); searchPerson('end'); } });
    ['start', 'end'].forEach((which) => {
      $(`${which}Query`).addEventListener('input', () => {
        const input = $(`${which}Query`);
        if (state.selected[which] && input.value !== state.selected[which].name) { state.selected[which] = null; renderPersonChoice(which, null); setApiStatus(); }
        clearTimeout(state.suggestionTimers[which]);
        if (input.value.trim().length >= 2) state.suggestionTimers[which] = setTimeout(() => searchPerson(which), 320);
        else $(`${which}Suggestions`).hidden = true;
      });
    });
    $('findPath').addEventListener('click', runSearch);
    $('zoomIn').addEventListener('click', () => setGraphZoom(1.18));
    $('zoomOut').addEventListener('click', () => setGraphZoom(0.84));
    $('resetGraph').addEventListener('click', () => { state.graph.scale = 1; state.graph.tx = 0; state.graph.ty = 0; applyGraphTransform(); });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.person-input-wrap')) {
        $('startSuggestions').hidden = true;
        $('endSuggestions').hidden = true;
      }
    });
    setupGraphInteractions();
  }

  function init() {
    attachEvents();
    renderPersonChoice('start', null);
    renderPersonChoice('end', null);
    setApiStatus();
  }

  init();
})();
