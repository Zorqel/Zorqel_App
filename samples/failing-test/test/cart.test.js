import assert from 'node:assert/strict'
import { test } from 'node:test'
import { total } from '../src/cart.js'

test('an empty cart costs nothing', () => assert.equal(total([]), 0))
test('adds every item', () => assert.equal(total([{ price: 10, quantity: 2 }, { price: 5, quantity: 1 }]), 25))
test('exactly 100 gets no discount', () => assert.equal(total([{ price: 50, quantity: 2 }]), 100))
test('over 100 gets 10% off', () => assert.equal(total([{ price: 100, quantity: 2 }]), 180))
