package lab

import (
	"bytes"
	"encoding/json"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"io"
	"reflect"
	"strings"
	"sync"
)

// Keep v1's json.Number handling for payloads while validating exact structural
// names, Unicode and duplicate keys with the standard RFC 7493 scanner.
type wireField struct {
	typ      reflect.Type
	required bool
}

var wireTypes sync.Map
var rawType = reflect.TypeFor[json.RawMessage]()

func fieldsOf(t reflect.Type) map[string]wireField {
	if f, ok := wireTypes.Load(t); ok {
		return f.(map[string]wireField)
	}
	f := map[string]wireField{}
	required := t == reflect.TypeFor[Recording]() || t == reflect.TypeFor[Event]() ||
		t == reflect.TypeFor[Outcome]() || t == reflect.TypeFor[Receipt]()
	for _, field := range reflect.VisibleFields(t) {
		if !field.IsExported() || field.Anonymous {
			continue
		}
		name, options, _ := strings.Cut(field.Tag.Get("json"), ",")
		if name == "-" {
			continue
		}
		if name == "" {
			name = field.Name
		}
		f[name] = wireField{field.Type, required && !strings.Contains(options, "omitempty")}
	}
	wireTypes.Store(t, f)
	return f
}

func validateShape(raw []byte, dst any) error {
	t := reflect.TypeOf(dst)
	if t == nil || t.Kind() != reflect.Pointer {
		return errors.New("JSON destination requires a pointer")
	}
	d := jsontext.NewDecoder(bytes.NewReader(raw))
	if err := checkValue(d, t.Elem()); err != nil {
		return err
	}
	if _, err := d.ReadToken(); err != io.EOF {
		return errors.New("expected a single JSON document")
	}
	return nil
}

func checkValue(d *jsontext.Decoder, t reflect.Type) error {
	if t.Kind() == reflect.Pointer {
		if d.PeekKind() == 'n' {
			return d.SkipValue()
		}
		t = t.Elem()
	}
	if t == rawType || t.Kind() == reflect.Interface || t.Kind() == reflect.Map {
		return d.SkipValue()
	}
	k := d.PeekKind()
	if k == 'n' {
		// Legacy scenarios can serialize absent profiles and fault lists as null.
		if t.Kind() == reflect.Slice && t != reflect.TypeFor[[]Receipt]() && t != reflect.TypeFor[[]Event]() {
			return d.SkipValue()
		}
		return errors.New("null is invalid for a typed JSON field")
	}
	if t.Kind() == reflect.Struct && k == '{' {
		if _, err := d.ReadToken(); err != nil {
			return err
		}
		fields := fieldsOf(t)
		seen := map[string]bool{}
		for d.PeekKind() == '"' {
			key, err := d.ReadToken()
			if err != nil {
				return err
			}
			field, ok := fields[key.String()]
			if !ok {
				return errors.New("unknown or incorrectly cased JSON field")
			}
			seen[key.String()] = true
			if err := checkValue(d, field.typ); err != nil {
				return err
			}
		}
		if _, err := d.ReadToken(); err != nil {
			return err
		}
		for key, field := range fields {
			if field.required && !seen[key] {
				return fmt.Errorf("missing required evidence field %s", key)
			}
		}
		return nil
	}
	if t.Kind() == reflect.Slice && k == '[' {
		if _, err := d.ReadToken(); err != nil {
			return err
		}
		for d.PeekKind() != ']' {
			if err := checkValue(d, t.Elem()); err != nil {
				return err
			}
		}
		_, err := d.ReadToken()
		return err
	}
	return d.SkipValue()
}
