#!/usr/bin/env ruby
# Validate the tracked-support forms without creating issues or requiring gems.
# Run from any directory: ruby scripts/check-issue-forms.rb
require "yaml"
require "uri"

directory = File.expand_path("../.github/ISSUE_TEMPLATE", __dir__)
required_fields = {
  "bug_report.yml" => %w[version device os_version edition conversation_source reproduce expected actual privacy],
  "feature_request.yml" => %w[problem outcome privacy],
  "support_question.yml" => %w[version device os_version question privacy],
}
errors = []
required_fields.each do |filename, required|
  form = YAML.safe_load(File.read(File.join(directory, filename)))
  %w[name description body].each { |key| errors << "#{filename}: missing #{key}" unless form[key] }
  fields = form.fetch("body")
  ids = fields.map { |field| field["id"] }.compact
  errors << "#{filename}: duplicate field IDs" unless ids.uniq == ids
  fields.each do |field|
    type = field.fetch("type")
    errors << "#{filename}: unsupported field #{type}" unless %w[markdown input textarea dropdown checkboxes].include?(type)
    attributes = field.fetch("attributes")
    if type == "markdown"
      errors << "#{filename}: empty guidance" if attributes.fetch("value", "").strip.empty?
      next
    end
    errors << "#{filename}: invalid field ID" unless /\A[a-zA-Z0-9_-]+\z/.match?(field.fetch("id"))
    errors << "#{filename}: empty label" if attributes.fetch("label", "").strip.empty?
    if %w[dropdown checkboxes].include?(type)
      options = attributes.fetch("options", [])
      errors << "#{filename}: missing or duplicated options" if options.empty? || options.uniq != options
    end
  end
  required.each do |id|
    field = fields.find { |entry| entry["id"] == id }
    required_input = field && (field.dig("validations", "required") == true ||
      (field["type"] == "checkboxes" && field.fetch("attributes").fetch("options").any? { |option| option["required"] == true }))
    errors << "#{filename}: #{id} must be required" unless required_input
  end
  guidance = fields.select { |field| field["type"] == "markdown" }.map { |field| field.dig("attributes", "value") }.join
  errors << "#{filename}: missing private reporting route" unless guidance.include?("https://unixwzrd.ai/contact/#private-inquiries")
  errors << "#{filename}: unexpected automatic assignment" if form.key?("labels") || form.key?("assignees")
  if filename == "bug_report.yml"
    version = fields.find { |field| field["id"] == "version" }
    errors << "#{filename}: versions must remain free text, not a stale release list" unless version["type"] == "input"
    %w[ChatGPT ChatGPT\ Work Dots].each do |source|
      choices = fields.find { |field| field["id"] == "conversation_source" }.dig("attributes", "options")
      errors << "#{filename}: missing source #{source}" unless choices.include?(source)
    end
  end
end

config = YAML.safe_load(File.read(File.join(directory, "config.yml")))
errors << "Chooser must direct ordinary support through a form" unless config["blank_issues_enabled"] == false
config.fetch("contact_links").each do |link|
  url = URI.parse(link.fetch("url"))
  errors << "Unexpected contact destination: #{url}" unless url.scheme == "https" && url.host == "unixwzrd.ai"
end
unless errors.empty?
  abort errors.join("\n")
end
puts "LogGPT issue forms valid: bug report, feature request, support question, and chooser. No issues created."
