(() => {
  'use strict';

  const PROXY_BASE = '/.netlify/functions/tmdb';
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

  function hashAngle(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) / 4294967295 * Math.PI * 2;
  }

  function renderGraph(routes) {
    const svg = $('connectionGraph');
    const peopleByDepth = new Map();
    const edgeMap = new Map();
    const stageColors = ['#3977d5', '#36b9ae', '#8b78df', '#f29a50', '#fa83a7', '#6b9dce'];

    routes.forEach((route) => {
      route.people.forEach((person, depth) => {
        if (!peopleByDepth.has(depth)) peopleByDepth.set(depth, new Map());
        peopleByDepth.get(depth).set(String(person.id), person);
        if (depth < route.legs.length) {
          const next = route.people[depth + 1];
          const key = [String(person.id), String(next.id)].sort().join('|');
          if (!edgeMap.has(key)) edgeMap.set(key, { from: person, to: next, depth, title: route.legs[depth] });
        }
      });
    });

    const maxDepth = Math.max(1, ...Array.from(peopleByDepth.keys()));
    const totalNodes = Array.from(peopleByDepth.values()).reduce((sum, layer) => sum + layer.size, 0);
    const radius = Math.max(210, 115 + maxDepth * 72 + Math.sqrt(totalNodes) * 15);
    const width = Math.max(760, radius * 2 + 190);
    const height = Math.max(650, radius * 2 + 150);
    const cx = width / 2;
    const cy = height / 2;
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
    marker.setAttribute('orient', 'auto-start-reverse');
    const arrow = document.createElementNS(ns, 'path');
    arrow.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
    arrow.setAttribute('fill', '#536b7e');
    marker.append(arrow);
    defs.append(marker);
    svg.append(defs);

    const group = document.createElementNS(ns, 'g');
    group.setAttribute('id', 'graphTransform');
    svg.append(group);

    const positions = new Map();
    peopleByDepth.forEach((layer, depth) => {
      const people = Array.from(layer.values()).sort((a, b) => hashAngle(String(a.id)) - hashAngle(String(b.id)));
      const ringRadius = depth === 0 ? 0 : 82 + depth * Math.min(82, radius / (maxDepth + 1));
      if (depth === 0) {
        const person = people[0];
        positions.set(String(person.id), { x: cx - radius * 0.78, y: cy });
        return;
      }
      const angleOffset = hashAngle(people.map((p) => p.id).join('-')) * 0.22 + (depth % 2) * 0.18;
      people.forEach((person, index) => {
        const angle = angleOffset + (Math.PI * 2 * index / Math.max(1, people.length));
        positions.set(String(person.id), {
          x: cx + Math.cos(angle) * ringRadius,
          y: cy + Math.sin(angle) * ringRadius
        });
      });
    });

    // Nudge the destination toward the opposite side of the circular map.
    const lastLayer = peopleByDepth.get(maxDepth);
    if (lastLayer && lastLayer.size === 1) {
      const person = Array.from(lastLayer.values())[0];
      positions.set(String(person.id), { x: cx + radius * 0.78, y: cy });
    }

    edgeMap.forEach((entry) => {
      const a = positions.get(String(entry.from.id));
      const b = positions.get(String(entry.to.id));
      if (!a || !b) return;
      const path = document.createElementNS(ns, 'path');
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const bend = ((entry.depth % 2) ? 1 : -1) * Math.min(48, Math.hypot(dx, dy) * 0.12);
      const nx = -dy / (Math.hypot(dx, dy) || 1);
      const ny = dx / (Math.hypot(dx, dy) || 1);
      const c1x = a.x + dx * 0.33 + nx * bend;
      const c1y = a.y + dy * 0.33 + ny * bend;
      const c2x = a.x + dx * 0.67 + nx * bend;
      const c2y = a.y + dy * 0.67 + ny * bend;
      path.setAttribute('d', `M ${a.x} ${a.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${b.x} ${b.y}`);
      path.setAttribute('class', 'edge-path');
      path.setAttribute('stroke', stageColors[entry.depth % stageColors.length]);
      path.setAttribute('marker-end', 'url(#map-arrowhead)');
      const edgeTitle = document.createElementNS(ns, 'title');
      edgeTitle.textContent = `${entry.from.name} — ${entry.title.title}${entry.title.year ? ` (${entry.title.year})` : ''} — ${entry.to.name}`;
      path.append(edgeTitle);
      group.append(path);
    });

    peopleByDepth.forEach((layer, depth) => {
      layer.forEach((person) => {
        const pos = positions.get(String(person.id));
        const color = stageColors[depth % stageColors.length];
        const node = document.createElementNS(ns, 'g');
        const isEndpoint = depth === 0 || depth === maxDepth;
        node.setAttribute('class', `graph-node${isEndpoint ? ' start-end' : ''}`);
        node.setAttribute('transform', `translate(${pos.x} ${pos.y})`);
        node.setAttribute('tabindex', '0');
        node.setAttribute('role', 'link');
        node.setAttribute('aria-label', `Open person profile for ${person.name}`);
        node.dataset.personId = person.id;

        const title = document.createElementNS(ns, 'title');
        title.textContent = `${person.name} — click to open profile`;
        node.append(title);

        const ring = document.createElementNS(ns, 'circle');
        ring.setAttribute('class', 'node-ring');
        ring.setAttribute('r', '34');
        ring.setAttribute('stroke', color);
        node.append(ring);

        if (person.profile_path) {
          const clipId = `portrait-clip-${String(person.id).replace(/[^a-zA-Z0-9_-]/g, '')}`;
          const defsNode = document.createElementNS(ns, 'defs');
          const clip = document.createElementNS(ns, 'clipPath');
          clip.setAttribute('id', clipId);
          clip.setAttribute('clipPathUnits', 'userSpaceOnUse');
          const clipCircle = document.createElementNS(ns, 'circle');
          clipCircle.setAttribute('r', '29');
          clip.append(clipCircle);
          defsNode.append(clip);
          node.append(defsNode);

          const portrait = document.createElementNS(ns, 'image');
          portrait.setAttribute('class', 'node-photo');
          portrait.setAttribute('href', imageUrl(person.profile_path));
          portrait.setAttribute('x', '-29');
          portrait.setAttribute('y', '-29');
          portrait.setAttribute('width', '58');
          portrait.setAttribute('height', '58');
          portrait.setAttribute('preserveAspectRatio', 'xMidYMid slice');
          portrait.setAttribute('clip-path', `url(#${clipId})`);
          node.append(portrait);
        } else {
          const fallback = document.createElementNS(ns, 'text');
          fallback.setAttribute('y', '5');
          fallback.setAttribute('fill', color);
          fallback.textContent = person.name.split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase();
          node.append(fallback);
        }

        const label = document.createElementNS(ns, 'text');
        label.setAttribute('y', '53');
        label.textContent = person.name.length > 24 ? `${person.name.slice(0, 22)}…` : person.name;
        node.append(label);

        const role = document.createElementNS(ns, 'text');
        role.setAttribute('y', '68');
        role.setAttribute('class', 'node-role');
        role.textContent = isEndpoint ? (depth === 0 ? 'START' : 'FINISH') : `DEGREE ${depth}`;
        node.append(role);

        node.addEventListener('click', () => window.open(profileUrl(person.id), '_blank', 'noopener,noreferrer'));
        node.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') window.open(profileUrl(person.id), '_blank', 'noopener,noreferrer');
        });
        group.append(node);
      });
    });

    applyGraphTransform();
  }

  function applyGraphTransform() {
    const group = $('graphTransform');
    if (!group) return;
    const { scale, tx, ty } = state.graph;
    group.setAttribute('transform', `translate(${tx} ${ty}) scale(${scale})`);
  }

  function renderResults(result, searched) {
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
    renderGraph(result.routes);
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
      renderResults(found, { start, end });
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

  function setGraphZoom(factor) {
    state.graph.scale = Math.max(0.45, Math.min(2.6, state.graph.scale * factor));
    applyGraphTransform();
  }

  function setupGraphInteractions() {
    const svg = $('connectionGraph');
    svg.addEventListener('wheel', (event) => {
      event.preventDefault();
      setGraphZoom(event.deltaY < 0 ? 1.1 : 0.9);
    }, { passive: false });
    svg.addEventListener('pointerdown', (event) => {
      if (event.target.closest('.graph-node')) return;
      state.graph.dragging = true;
      state.graph.lastX = event.clientX;
      state.graph.lastY = event.clientY;
      svg.classList.add('dragging');
      svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener('pointermove', (event) => {
      if (!state.graph.dragging) return;
      const rect = svg.getBoundingClientRect();
      const unitX = state.graph.width / rect.width;
      const unitY = state.graph.height / rect.height;
      state.graph.tx += (event.clientX - state.graph.lastX) * unitX;
      state.graph.ty += (event.clientY - state.graph.lastY) * unitY;
      state.graph.lastX = event.clientX;
      state.graph.lastY = event.clientY;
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