-include .env

DB_USER ?= postgres
DB_PASS ?= postgres
DB_HOST ?= localhost
DB_PORT ?= 5432
DB_NAME ?= mydb

run: node_modules
	DATABASE_URL="postgres://$(DB_USER):$(DB_PASS)@$(DB_HOST):$(DB_PORT)/$(DB_NAME)" node server.js

node_modules:
	npm install

.PHONY: run
