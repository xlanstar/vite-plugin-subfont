import './style.css'

const button = document.querySelector('[aria-expanded]')
button?.addEventListener('click', () => {
  const open = button.getAttribute('aria-expanded') !== 'true'
  button.setAttribute('aria-expanded', String(open))
  document.getElementById('menu').hidden = !open
})

const canvas = document.querySelector('canvas')
if (canvas) {
  const font = '700 20px "Inter Variable"'
  await document.fonts.load(font)
  const context = canvas.getContext('2d')
  context.font = font
  context.fillText('Canvas', 0, 30)
}
