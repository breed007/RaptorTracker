import React from 'react'
import { Bar } from 'react-chartjs-2'
import { Chart as ChartJS, CategoryScale, LinearScale, BarElement, Tooltip } from 'chart.js'
import { useThemeTokens } from '../lib/themeTokens'
import { currentUnits } from '../lib/units'

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip)

export default function SpendChart({ data }) {
  const t = useThemeTokens()

  if (!data || data.length === 0) {
    return (
      <div className="flex items-center justify-center h-32 text-raptor-muted text-sm">
        No spend data yet — install some mods with costs
      </div>
    )
  }

  const sorted = [...data].sort((a, b) => b.spend - a.spend)

  const chartData = {
    labels: sorted.map(d => d.category.replace('_', ' ')),
    datasets: [{
      data: sorted.map(d => d.spend),
      backgroundColor: t.accent,
      hoverBackgroundColor: t.accentHover,
      borderRadius: 4,
      borderSkipped: false,
    }]
  }

  const options = {
    indexAxis: 'y',
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          label: ctx => ` ${currentUnits().money(ctx.parsed.x)}`
        },
      }
    },
    scales: {
      x: {
        grid: { color: t.grid },
        ticks: {
          color: t.tick,
          callback: v => currentUnits().moneyAxis(v)
        },
        border: { color: t.axis }
      },
      y: {
        grid: { display: false },
        ticks: { color: t.label, font: { size: 11 } },
        border: { color: t.axis }
      }
    }
  }

  return (
    <div style={{ height: Math.max(data.length * 36, 120) }}>
      <Bar data={chartData} options={options} aria-label={`Spend by category: ${sorted.map(d => `${d.category.replace('_', ' ')} ${currentUnits().money0(d.spend)}`).join(', ')}`} />
    </div>
  )
}
