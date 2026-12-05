"use client"

import * as React from "react"

/**
 * Hidden input that carries a custom field's value into a native form post.
 *
 * Custom fields (DatePicker, TimeSelect) render buttons, so a parent form that
 * listens for `input`/`change` (dirty tracking, live previews) would never hear
 * about edits. `useFormValueEvents` re-dispatches both events from the hidden
 * input after a user edit has rendered, so `new FormData(form)` already holds
 * the new value when the listener runs. Programmatic value changes stay silent,
 * as they do on native inputs.
 */
function useFormValueEvents(value: string) {
  const ref = React.useRef<HTMLInputElement>(null)
  const pending = React.useRef(false)

  React.useEffect(() => {
    if (!pending.current) return
    pending.current = false
    const input = ref.current
    if (!input) return
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.dispatchEvent(new Event("change", { bubbles: true }))
  }, [value])

  const markUserChange = React.useCallback(() => {
    pending.current = true
  }, [])

  return { ref, markUserChange }
}

function FormValueInput({
  name,
  value,
  inputRef,
}: {
  name?: string
  value: string
  inputRef: React.Ref<HTMLInputElement>
}) {
  if (!name) return null
  return <input ref={inputRef} type="hidden" name={name} value={value} />
}

export { FormValueInput, useFormValueEvents }
