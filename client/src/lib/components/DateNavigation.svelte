<script>
  import { createEventDispatcher, tick } from 'svelte';
  import AppIcon from './AppIcon.svelte';
  import { MONTHS, calendarWeeks, calendarDayLabel, selectedCalendarDay } from '../calendar.js';
  import { chooseCalendarDate, chooseCustomDate } from '../workspaceState.js';

  export let years = [];
  export let year = '';
  export let month = '';
  export let since = '';
  export let until = '';
  const dispatch = createEventDispatcher();
  const newestFirstMonths = MONTHS.map((name, index) => ({
    name,
    number: String(index + 1).padStart(2, '0'),
  })).reverse();
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  let expandedYears = {};
  let expandedMonths = {};
  let calendarPanels = {};
  let lastSelection = '';
  $: selectedDay = selectedCalendarDay(since, until);
  $: activeYear = selectedDay ? selectedDay.slice(0, 4) : year;
  $: activeMonth = selectedDay ? selectedDay.slice(5, 7) : month;
  $: selection = `${activeYear}-${activeMonth}-${selectedDay}`;
  // Reveal a restored/deep-linked date, but still allow its disclosures to close.
  $: if (selection !== lastSelection) {
    lastSelection = selection;
    if (activeYear) expandedYears = { ...expandedYears, [activeYear]: true };
    if (activeYear && activeMonth) {
      expandedMonths = { ...expandedMonths, [`${activeYear}-${activeMonth}`]: true };
      void revealCalendar(`${activeYear}-${activeMonth}`);
    }
  }
  async function revealCalendar(key) {
    await tick();
    calendarPanels[key]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function revealWhenMounted(panel) {
    // Counts can arrive after URL restoration, or after reopening the mobile rail.
    void tick().then(() => {
      if (panel.isConnected) panel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }
  function toggleMonth(key) {
    expandedMonths = { ...expandedMonths, [key]: !expandedMonths[key] };
    if (expandedMonths[key]) void revealCalendar(key);
  }
  function chooseMonth(year, month = '') {
    dispatch('select', chooseCalendarDate(year, month));
  }
</script>

<nav class="date-nav" aria-label="Browse by date">
  <p class="date-help" title="Counts include all dated journal entries, regardless of search or other filters.">Library totals</p>
  {#each years as row (row.year)}
    <div class="date-year">
      <div class="date-row">
        <button class="disclosure" aria-label={`${expandedYears[row.year] ? 'Hide' : 'Show'} months in ${row.year}`} aria-expanded={Boolean(expandedYears[row.year])} aria-controls={`months-${row.year}`} on:click={() => expandedYears = { ...expandedYears, [row.year]: !expandedYears[row.year] }}>
          <span class:expanded={expandedYears[row.year]}><AppIcon name="chevron" size={14}/></span>
        </button>
        <button class="date-label" class:is-active={activeYear === row.year} aria-pressed={year === row.year && !month && !selectedDay} aria-label={`${row.year}, ${row.count} ${row.count === 1 ? 'recording' : 'recordings'}`} on:click={() => chooseMonth(row.year)}>
          <span>{row.year}</span><span class="count">{row.count}</span>
        </button>
      </div>
      {#if expandedYears[row.year]}
        <div id={`months-${row.year}`}>
          {#each newestFirstMonths as { name, number } (number)}
            {@const key = `${row.year}-${number}`}
            {@const totals = row.months?.find(item => item.month === number)}
            <div class="date-row month-row">
              <button class="disclosure" aria-label={`${expandedMonths[key] ? 'Hide' : 'Show'} calendar for ${name} ${row.year}`} aria-expanded={Boolean(expandedMonths[key])} aria-controls={`calendar-${key}`} on:click={() => toggleMonth(key)}>
                <span class:expanded={expandedMonths[key]}><AppIcon name="chevron" size={14}/></span>
              </button>
              <button class="date-label" class:is-active={activeYear === row.year && activeMonth === number} aria-pressed={year === row.year && month === number && !selectedDay} aria-label={`${name} ${row.year}${row.months ? `, ${totals?.count || 0} ${totals?.count === 1 ? 'recording' : 'recordings'}` : ''}`} on:click={() => chooseMonth(row.year, number)}>
                <span>{name}</span><span class="count">{row.months ? totals?.count || 0 : '—'}</span>
              </button>
            </div>
            {#if expandedMonths[key]}
              <div id={`calendar-${key}`} class="month-calendar" bind:this={calendarPanels[key]} use:revealWhenMounted>
                {#if row.months}
                  <table aria-label={`${name} ${row.year} recording dates`}>
                    <thead><tr>{#each weekdays as weekday}<th scope="col" abbr={weekday}>{weekday.slice(0, 2)}</th>{/each}</tr></thead>
                    <tbody>
                      {#each calendarWeeks(row.year, number, totals?.days) as week}
                        <tr>{#each week as cell}<td>
                          {#if cell?.count}
                            <button class="day" class:is-selected={selectedDay === cell.date} aria-pressed={selectedDay === cell.date} aria-label={`${calendarDayLabel(cell.date)}, ${cell.count} ${cell.count === 1 ? 'recording' : 'recordings'}`} title={`${calendarDayLabel(cell.date)} · ${cell.count} ${cell.count === 1 ? 'recording' : 'recordings'}`} on:click={() => dispatch('select', chooseCustomDate(cell.date, cell.date))}>{cell.day}<span class="dot" aria-hidden="true"></span></button>
                          {:else if cell}<span class="empty-day">{cell.day}</span>{/if}
                        </td>{/each}</tr>
                      {/each}
                    </tbody>
                  </table>
                  <p class="calendar-help">{totals?.count ? 'Choose a dotted day to filter.' : 'No recordings this month.'}</p>
                {:else}
                  <p class="calendar-help">Calendar counts unavailable. Restart DictaWhisper and refresh to load the updated index service.</p>
                {/if}
              </div>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/each}
</nav>

<style>
  .date-help, .calendar-help { color: var(--dw-text-muted); font-size: 0.6875rem; line-height: 1.45; }
  .date-help { margin: -4px 0 8px; }
  .date-row { display: flex; align-items: center; gap: 2px; }
  .month-row { padding-left: 6px; }
  button { border: 0; font: inherit; cursor: pointer; background: transparent; color: var(--dw-text-muted); border-radius: 6px; }
  button:hover { background: var(--dw-bg-hover); color: var(--dw-text); }
  button:focus-visible { outline: 2px solid var(--dw-focus); outline-offset: 1px; }
  .disclosure { flex: 0 0 28px; width: 28px; min-height: 36px; display: grid; place-items: center; }
  .disclosure span { display: flex; }
  .disclosure .expanded { transform: rotate(90deg); }
  .date-label { flex: 1; min-width: 0; min-height: 36px; display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 8px; font-size: 0.8125rem; text-align: left; }
  .date-label.is-active { background: rgb(245 158 11 / 0.12); color: var(--dw-accent-bright); }
  .count { font-size: 0.75rem; font-variant-numeric: tabular-nums; }
  .month-calendar { margin: 4px 0 10px; padding: 6px 0; border-top: 1px solid var(--dw-border); border-bottom: 1px solid var(--dw-border); }
  table { width: 100%; table-layout: fixed; border-collapse: collapse; }
  th { color: var(--dw-text-muted); font-size: 0.625rem; font-weight: 500; text-align: center; padding: 2px 0 4px; }
  td { padding: 1px; text-align: center; }
  .day, .empty-day { width: 100%; min-height: 32px; display: flex; align-items: center; justify-content: center; font-size: 0.75rem; font-variant-numeric: tabular-nums; }
  .empty-day { color: var(--dw-text-muted); }
  .day { position: relative; color: var(--dw-accent-bright); background: rgb(231 182 87 / 0.08); font-weight: 600; padding-bottom: 3px; }
  .day:hover { background: rgb(231 182 87 / 0.2); }
  .dot { position: absolute; bottom: 4px; width: 3px; height: 3px; border-radius: 50%; background: currentColor; }
  .day.is-selected { background: var(--dw-accent-bright); color: var(--dw-bg); box-shadow: inset 0 0 0 1px currentColor; }
  .calendar-help { margin: 6px 3px 0; }
  @media (pointer: coarse) { .date-label, .disclosure, .day, .empty-day { min-height: 44px; } }
  @media (forced-colors: active) { .day { border: 1px solid ButtonText; } .day.is-selected, .date-label.is-active { outline: 2px solid Highlight; } .dot { background: ButtonText; } }
</style>
