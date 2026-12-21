Component({
  properties: {
    sheet: { type: Object, value: null },
    busy: { type: Boolean, value: false }
  },
  data: { values: {}, labels: {}, error: '' },
  observers: {
    sheet(sheet) {
      if (!sheet) return
      const values = {}
      const labels = {}
      sheet.fields.forEach(field => {
        values[field.key] = field.value ?? ''
        const found = field.options?.find(option => option.value === field.value)
        labels[field.key] = found?.label || field.placeholder || '请选择'
      })
      this.setData({ values, labels, error: '' })
    }
  },
  methods: {
    input(event) { this.setData({
        ['values.' + event.currentTarget.dataset.key]: event.detail.value, error: '' }) },
    select(event) {
      const key = event.currentTarget.dataset.key
      const field = this.data.sheet.fields.find(item => item.key === key)
      const option = field.options[Number(event.detail.value)]
      if (option) this.setData({
        ['values.' + key]: option.value, ['labels.' + key]: option.label, error: '' })
    },
    close() { if (!this.data.busy) this.triggerEvent('close') },
    absorb() {},
    submit() {
      if (!this.data.sheet || this.data.busy) return
      const values = { ...this.data.values }
      const invalid = this.data.sheet.fields.find(field => field.required && !String(values[field.key] ??
        '').trim())
      if (invalid) { this.setData({ error: '请填写' + invalid.label }); return }
      this.triggerEvent('submit', values)
    }
  }
})
